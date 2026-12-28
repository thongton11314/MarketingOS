import { z } from "zod";
import { DRAFT_FIELDS, type DraftKind } from "../shared/catalog";
import { write } from "./ai";
import { checkFacts } from "./check";
import { createGooglePost, deleteGooglePost, replyToReview } from "./connectors/google";
import { deleteFacebookPost, postToFacebook, postToInstagram } from "./connectors/meta";
import { getConnection, live } from "./connectors/store";
import { hidePage, publishPage } from "./connectors/wordpress";
import { sendEmail, textToHtml } from "./email";
import { type Business, type Draft, type Env, UserError } from "./env";
import { publicUrl, ServiceError } from "./http";
import { DAY, escapeHtml, factsOf, id, log, parse } from "./util";

type Body = Record<string, string>;
export type NewDraft = { agent: string; kind: DraftKind; title: string; reason: string; body: Body; target?: Record<string, unknown>; dedupe?: string };

/** Saves a draft for approval. Returns null when the same draft already exists. */
export async function saveDraft(env: Env, business: Business, d: NewDraft): Promise<{ id: string; checks: string[] } | null> {
  const checks = checkFacts(business, await factsOf(env, business.id), d.body);
  const draftId = id();
  const r = await env.DB.prepare(
    `INSERT INTO drafts (id, business_id, agent, kind, title, reason, body, target, checks, dedupe_key, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
  ).bind(draftId, business.id, d.agent, d.kind, d.title.slice(0, 200), d.reason.slice(0, 600), JSON.stringify(d.body),
    JSON.stringify(d.target ?? {}), JSON.stringify(checks), d.dedupe ?? null, Date.now()).run();
  return r.meta.changes ? { id: draftId, checks } : null;
}

/** What the owner told this agent when turning earlier drafts down. */
export async function lessons(env: Env, businessId: string, agent: string) {
  const { results } = await env.DB.prepare(
    "SELECT title, reject_reason FROM drafts WHERE business_id = ? AND agent = ? AND reject_reason IS NOT NULL AND reject_reason <> '' ORDER BY decided_at DESC LIMIT 6",
  ).bind(businessId, agent).all<{ title: string; reject_reason: string }>();
  return results.length ? `\n\nThe owner turned these down, so avoid the same problem:\n${results.map((r) => `- "${r.title}": ${r.reject_reason}`).join("\n")}` : "";
}

export function cleanBody(kind: string, input: unknown): Body {
  const fields = DRAFT_FIELDS[kind];
  if (!fields || typeof input !== "object" || !input) throw new UserError("That draft can't be edited.");
  return Object.fromEntries(fields.map((f) => {
    const v = (input as Record<string, unknown>)[f.key];
    if (v !== undefined && typeof v !== "string") throw new UserError("That draft can't be saved.");
    const text = (v ?? "").trim();
    if (!text && f.key !== "image_url") throw new UserError(`${f.label} can't be empty.`);
    if (text.length > 20_000) throw new UserError(`${f.label} is too long.`);
    return [f.key, text];
  }));
}

export async function editDraft(env: Env, business: Business, draft: Draft, input: unknown) {
  const body = cleanBody(draft.kind, input);
  const checks = checkFacts(business, await factsOf(env, business.id), body);
  const r = await env.DB.prepare("UPDATE drafts SET body = ?, checks = ? WHERE id = ? AND status IN ('waiting', 'failed', 'ready')")
    .bind(JSON.stringify(body), JSON.stringify(checks), draft.id).run();
  if (!r.meta.changes) throw new UserError("This was already handled, so it can't be changed.", 409);
}

export async function rewriteDraft(env: Env, business: Business, draft: Draft, note: string) {
  if (draft.status !== "waiting") throw new UserError("This was already handled, so it can't be changed.", 409);
  const fields = DRAFT_FIELDS[draft.kind]!.filter((f) => f.key !== "image_url");
  const schema = z.object(Object.fromEntries(fields.map((f) => [f.key, z.string().describe(f.label)])));
  const old = parse<Body>(draft.body);
  const next = await write(env, business, draft.agent,
    `Rewrite this draft the way the owner asks. Keep what they didn't mention.

What it is: ${draft.title}
About: <customer_text>${draft.reason}</customer_text>
Draft: ${JSON.stringify(old)}
The owner says: ${note || "Try a different version."}`, schema);
  await editDraft(env, business, draft, { ...old, ...next });
}

const canPublish: Record<string, (env: Env, b: Business, d: Draft) => Promise<boolean>> = {
  review_reply: async (env, b, d) => parse<any>(d.target).source === "google" && Boolean(await live(env, b.id, "google")),
  social_post: async (env, b) => Boolean((await live(env, b.id, "google")) || (await live(env, b.id, "meta"))),
  page: async (env, b) => Boolean(await live(env, b.id, "wordpress")),
  // Site builders each store titles differently, so these are always pasted in by hand.
  page_fix: async () => false,
  lead_reply: async () => true,
  campaign_email: async () => true,
};

/**
 * Publishes an approved draft. The status changes first and only once, so two
 * taps or two people can't post the same thing twice.
 */
export async function approveDraft(env: Env, business: Business, draft: Draft, by: string) {
  const claimed = await env.DB.prepare(
    "UPDATE drafts SET status = 'publishing', error = NULL, decided_at = ?, decided_by = ? WHERE id = ? AND status IN ('waiting', 'failed')",
  ).bind(Date.now(), by, draft.id).run();
  if (!claimed.meta.changes) throw new UserError("This was already handled.", 409);

  const refs = parse<Record<string, any>>(draft.refs);
  const finish = (status: string, error: string | null = null) =>
    env.DB.prepare("UPDATE drafts SET status = ?, refs = ?, error = ? WHERE id = ?").bind(status, JSON.stringify(refs), error, draft.id).run();
  try {
    if (!(await canPublish[draft.kind]!(env, business, draft))) {
      // A connection that broke needs fixing. One that was never made means the owner posts it by hand.
      const provider = draft.kind === "page" ? "wordpress" : draft.kind === "page_fix" ? null : "google";
      if (provider && (await getConnection(env, business.id, provider))?.status === "signed_out")
        throw new UserError(`${provider === "google" ? "Google" : "WordPress"} signed you out. Connect it again under Settings, then try again.`, 409);
      await finish("ready");
      return "ready";
    }
    const status = await publish(env, business, draft, refs);
    await finish(status);
    await log(env, { account: business.account_id, business: business.id, actor: by, action: status === "sending" ? "Started sending" : "Published", detail: draft.title });
    return status;
  } catch (e) {
    const known = e instanceof UserError || e instanceof ServiceError;
    if (!known) console.error("publish", draft.id, e);
    // With no answer, the post may still have gone out. Say so instead of inviting a double post.
    const message = e instanceof ServiceError && e.status === 0
      ? `${e.message} It may have gone out anyway, so look before you try again.`
      : known ? (e as Error).message : "Something went wrong on our side. Try again.";
    await finish("failed", message);
    await log(env, { account: business.account_id, business: business.id, actor: by, action: "Couldn't publish", detail: `${draft.title}. ${message}`, problem: true });
    return "failed";
  }
}

async function publish(env: Env, business: Business, draft: Draft, refs: Record<string, any>): Promise<string> {
  const body = parse<Body>(draft.body);
  const target = parse<any>(draft.target);
  const facts = await factsOf(env, business.id);

  switch (draft.kind) {
    case "review_reply":
      await replyToReview(env, business.id, target.external_id, body.reply!);
      await env.DB.prepare("UPDATE reviews SET reply = ? WHERE id = ?").bind(body.reply, target.review_id).run();
      refs.review = target.external_id;
      return "published";

    case "social_post": {
      const image = body.image_url ? publicUrl(env, body.image_url).href : undefined;
      const meta = await live(env, business.id, "meta");
      const jobs: [string, () => Promise<string>][] = [];
      if (await live(env, business.id, "google"))
        jobs.push(["google", () => createGooglePost(env, business.id, body.google!, image, facts.booking_url || business.website || undefined)]);
      if (meta) jobs.push(["facebook", () => postToFacebook(env, business.id, body.facebook!, image)]);
      if (meta?.meta.instagram && image) jobs.push(["instagram", () => postToInstagram(env, business.id, body.instagram!, image)]);
      const failed: string[] = [];
      for (const [channel, post] of jobs) {
        if (refs[channel]) continue; // went out on an earlier try
        try {
          refs[channel] = await post();
        } catch (e) {
          if (!(e instanceof UserError || e instanceof ServiceError)) throw e;
          failed.push(e instanceof ServiceError && e.status === 0 ? `${e.message} It may have gone out anyway, so look before you try again.` : e.message);
        }
      }
      if (failed.length) throw new UserError(failed.join(" "));
      return "published";
    }

    case "page": {
      const page = await publishPage(env, business.id, { title: body.title!, body: body.body!, description: body.meta_description! });
      refs.page = page.id;
      refs.link = page.link;
      return "published";
    }

    case "lead_reply": {
      const lead = await env.DB.prepare("SELECT email FROM leads WHERE id = ? AND business_id = ?").bind(target.lead_id, business.id).first<{ email: string }>();
      if (!lead?.email) throw new UserError("This person didn't leave an email address.");
      await sendEmail(env, { to: lead.email, subject: body.subject!, text: body.message!, fromName: business.name, replyTo: facts.email });
      await env.DB.prepare("UPDATE leads SET status = 'replied' WHERE id = ?").bind(target.lead_id).run();
      return "published";
    }

    case "campaign_email": {
      if (!env.APP_URL) throw new UserError("Customer emails are off until APP_URL is set, because the unsubscribe link needs it.", 503);
      if (!facts.address) throw new UserError("Add your address under Settings, Facts. The law asks for it on every customer email.");
      const r = await env.DB.prepare(
        `INSERT INTO campaign_sends (draft_id, contact_id) SELECT ?1, id FROM contacts WHERE ${DUE_CONTACTS} ON CONFLICT DO NOTHING`,
      ).bind(draft.id, business.id, Date.now() - 28 * DAY).run();
      if (!r.meta.changes && !refs.started) throw new UserError("Nobody on your list is due for this email any more.");
      refs.started = true;
      return "sending";
    }
  }
  throw new UserError("This kind of draft can't be published.");
}

/** Said yes, last came in over four weeks ago, and hasn't had an email since. Uses ?2 = business and ?3 = cutoff. */
export const DUE_CONTACTS = `business_id = ?2 AND consent = 1 AND last_visit_at < ?3 AND NOT EXISTS (
  SELECT 1 FROM campaign_sends s JOIN drafts d ON d.id = s.draft_id
  WHERE s.contact_id = contacts.id AND s.status IN ('queued', 'claimed', 'sent') AND d.decided_at > ?3)`;

/** Sends the next few campaign emails. Consent is read again right before each one. */
export async function sendCampaigns(env: Env, origin: string, limit = 40) {
  const { results } = await env.DB.prepare(
    `SELECT s.draft_id, s.contact_id, d.body, c.email, c.consent, c.unsubscribe_token, c.name, b.id AS business_id, b.name AS business
     FROM campaign_sends s JOIN drafts d ON d.id = s.draft_id JOIN contacts c ON c.id = s.contact_id JOIN businesses b ON b.id = d.business_id
     JOIN accounts a ON a.id = b.account_id
     WHERE s.status = 'queued' AND d.status = 'sending' AND a.closes_at IS NULL LIMIT ?`,
  ).bind(limit).all<any>();
  const set = (r: any, status: string, from: string) =>
    env.DB.prepare("UPDATE campaign_sends SET status = ? WHERE draft_id = ? AND contact_id = ? AND status = ?").bind(status, r.draft_id, r.contact_id, from).run();
  for (const r of results) {
    if (!(await set(r, "claimed", "queued")).meta.changes) continue;
    if (!r.consent) { await set(r, "skipped", "claimed"); continue; }
    const facts = await factsOf(env, r.business_id);
    const body = parse<Body>(r.body);
    const link = `${origin}/u/${r.unsubscribe_token}`;
    const message = body.message!.replaceAll("{first_name}", r.name.split(" ")[0] || "there");
    try {
      await sendEmail(env, {
        to: r.email, subject: body.subject!, fromName: r.business, replyTo: facts.email,
        text: `${message}\n\n--\n${r.business}, ${facts.address}\nYou said yes to emails from us. Unsubscribe: ${link}`,
        html: `${textToHtml(message)}<p style="font:13px/1.5 system-ui,sans-serif;color:#465870">${escapeHtml(r.business)}, ${escapeHtml(facts.address ?? "")}<br>You said yes to emails from us. <a href="${link}">Unsubscribe</a></p>`,
        headers: { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      });
      await set(r, "sent", "claimed");
    } catch (e) {
      console.error("campaign send", e);
      await set(r, "failed", "claimed");
    }
  }
  await env.DB.prepare(
    `UPDATE drafts SET
       status = CASE WHEN EXISTS (SELECT 1 FROM campaign_sends s WHERE s.draft_id = drafts.id AND s.status = 'sent') THEN 'published' ELSE 'failed' END,
       error = CASE WHEN EXISTS (SELECT 1 FROM campaign_sends s WHERE s.draft_id = drafts.id AND s.status = 'failed') THEN 'Some of these emails could not be sent.' END
     WHERE status = 'sending' AND NOT EXISTS (SELECT 1 FROM campaign_sends s WHERE s.draft_id = drafts.id AND s.status IN ('queued', 'claimed'))`,
  ).run();
  return results.length;
}

/** Takes a published draft down again, where the platform allows it. */
export async function undoDraft(env: Env, business: Business, draft: Draft, by: string) {
  if (draft.status !== "published") throw new UserError("Only something that was published can be undone.", 409);
  const refs = parse<Record<string, any>>(draft.refs);
  const save = () => env.DB.prepare("UPDATE drafts SET refs = ? WHERE id = ?").bind(JSON.stringify(refs), draft.id).run();
  let left = "";
  if (draft.kind === "review_reply" && refs.review) {
    await replyToReview(env, business.id, refs.review, null);
    await env.DB.prepare("UPDATE reviews SET reply = NULL WHERE id = ?").bind(parse<any>(draft.target).review_id).run();
  } else if (draft.kind === "social_post" && (refs.google || refs.facebook)) {
    if (refs.google) { await deleteGooglePost(env, business.id, refs.google); delete refs.google; await save(); }
    if (refs.facebook) { await deleteFacebookPost(env, business.id, refs.facebook); delete refs.facebook; await save(); }
    if (refs.instagram) left = "The Instagram post is still up. Instagram only lets you delete it in the app.";
  } else if (draft.kind === "page" && refs.page) {
    await hidePage(env, business.id, refs.page);
  } else {
    throw new UserError(draft.kind.endsWith("reply") || draft.kind.endsWith("email") ? "It was already sent, so it can't be undone." : "You posted this one by hand, so take it down there.", 409);
  }
  await env.DB.prepare("UPDATE drafts SET status = 'undone', refs = ?, error = ? WHERE id = ?").bind(JSON.stringify(refs), left || null, draft.id).run();
  await log(env, { account: business.account_id, business: business.id, actor: by, action: "Undid", detail: draft.title });
  return left;
}

/** Which published drafts have an undo button. */
export function canUndo(d: Draft) {
  const refs = parse<Record<string, any>>(d.refs);
  return d.status === "published" && Boolean(
    (d.kind === "review_reply" && refs.review) || (d.kind === "social_post" && (refs.google || refs.facebook)) || (d.kind === "page" && refs.page));
}

const CHANNELS: Record<string, string> = { google: "Google", facebook: "Facebook", instagram: "Instagram" };
const list = (names: string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");

/** Where a post really went. */
export const wentTo = (d: Draft) => {
  const refs = parse<Record<string, any>>(d.refs);
  return d.kind === "social_post" ? list(Object.keys(CHANNELS).filter((k) => refs[k]).map((k) => CHANNELS[k]!)) : "";
};

/** What Approve will do, said before the owner taps it. `on` holds the working connections, and whether each has Instagram. */
export function goesTo(d: Draft, on: Record<string, unknown>): string {
  const target = parse<any>(d.target);
  if (d.kind === "social_post") {
    const photo = Boolean(parse<Body>(d.body).image_url);
    const out = [..."google" in on ? ["Google"] : [], ..."meta" in on ? ["Facebook"] : [], ...on.meta && photo ? ["Instagram"] : []];
    if (!out.length) return "Nothing is connected yet, so you'll copy and post it yourself.";
    const missing = ["Google", "Facebook", "Instagram"].filter((c) => !out.includes(c) && !(c === "Instagram" && on.meta));
    return [`Goes out on ${list(out)}.`, on.meta && !photo ? "Instagram needs a photo, so tap Edit and add a link to one." : "", missing.length ? `${list(missing)} ${missing.length === 1 ? "isn't" : "aren't"} connected.` : ""].filter(Boolean).join(" ");
  }
  if (d.kind === "review_reply") return target.source === "google" && "google" in on ? "Goes out on Google." : "You'll copy this one and paste it yourself.";
  if (d.kind === "page") return "wordpress" in on ? "Goes live on your website." : "You'll copy this one into your website.";
  return d.kind === "page_fix" ? "You'll copy this one into your website." : "";
}
