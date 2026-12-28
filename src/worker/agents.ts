import { z } from "zod";
import { type AgentId, AGENT_IDS, BUSINESS_TYPES, FACTS, type SiteCheck } from "../shared/catalog";
import { assertCanDraft, write } from "./ai";
import { syncCloudflare } from "./connectors/cloudflare";
import { syncGoogleNumbers, syncFollowed, syncReviews, syncSearches } from "./connectors/google";
import { approveDraft, DUE_CONTACTS, lessons, saveDraft } from "./drafts";
import { type Business, type Draft, type Env, UserError } from "./env";
import { ServiceError } from "./http";
import { quietDay } from "./insights";
import { openings } from "./market";
import { checkSite, type FullCheck } from "./sitecheck";
import { DAY, factsOf, id, log, parse } from "./util";

const EVERY: Record<AgentId, number> = {
  reviews: DAY, content: 7 * DAY, seo: 7 * DAY, leads: DAY / 24, campaigns: 7 * DAY, reporting: DAY,
};

export async function addAgents(env: Env, businessId: string) {
  const now = Date.now();
  // The first post is written during setup, so Content starts next week.
  await env.DB.batch(AGENT_IDS.map((a) =>
    env.DB.prepare("INSERT INTO agents (business_id, agent, next_run_at) VALUES (?,?,?)").bind(businessId, a, a === "content" ? now + EVERY.content : now)));
}

const count = async (env: Env, sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql).bind(...args).first<{ n: number }>())!.n;
const waiting = (env: Env, b: Business, agent: string) =>
  count(env, "SELECT COUNT(*) AS n FROM drafts WHERE business_id = ? AND agent = ? AND status = 'waiting'", b.id, agent);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Level = "ask" | "easy";
const run: Record<AgentId, (env: Env, b: Business, level: Level) => Promise<string>> = {
  async reviews(env, b, level) {
    await syncReviews(env, b);
    const { results } = await env.DB.prepare(
      `SELECT * FROM reviews r WHERE business_id = ? AND reply IS NULL AND rating > 0
       AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.business_id = r.business_id AND d.dedupe_key = 'review:' || r.id)
       ORDER BY reviewed_at DESC LIMIT 5`,
    ).bind(b.id).all<any>();
    if (!results.length) return "Every review has an answer or a draft.";
    const past = await lessons(env, b.id, "reviews");
    let sent = 0;
    for (const r of results) {
      const { reply } = await write(env, b, "reviews",
        `Write the owner's public reply to this review. One to three sentences. Mention something specific they said. Thank them by first name if it looks like a real name.
For 3 stars or fewer: acknowledge what went wrong without excuses or admitting fault for injuries or legal matters, and invite them to get in touch using the saved phone or email.

Stars: ${r.rating} of 5
Name: <customer_text>${r.author}</customer_text>
Review: <customer_text>${r.text || "(stars only, no words)"}</customer_text>${past}`,
        z.object({ reply: z.string() }));
      const saved = await saveDraft(env, b, {
        agent: "reviews", kind: "review_reply", title: `Reply to ${r.author}, ${plural(r.rating, "star")}`,
        reason: r.text || "Left stars without words.", body: { reply }, dedupe: `review:${r.id}`,
        target: { review_id: r.id, external_id: r.external_id, source: r.source, rating: r.rating },
      });
      // Review text is written by strangers, so only short 5-star replies that match every fact go out alone.
      if (saved && level === "easy" && r.rating === 5 && r.source === "google" && !saved.checks.length && reply.length < 400 && !/https?:|www\./i.test(reply)) {
        const d = (await env.DB.prepare("SELECT * FROM drafts WHERE id = ?").bind(saved.id).first<Draft>())!;
        if ((await approveDraft(env, b, d, "Reviews agent")) === "published") sent++;
      }
    }
    return `Wrote ${plural(results.length, "reply", "replies")}${sent ? ` and sent ${sent}` : ""}.`;
  },

  async content(env, b) {
    if ((await waiting(env, b, "content")) >= 2) return "Two posts are already waiting for you.";
    const { results } = await env.DB.prepare("SELECT title FROM drafts WHERE business_id = ? AND agent = 'content' ORDER BY created_at DESC LIMIT 8")
      .bind(b.id).all<{ title: string }>();
    const quiet = await quietDay(env, b);
    const post = await write(env, b, "content",
      `Write one post for this week, fitted to three places.
- google: up to 60 words, useful to someone searching nearby. Say the town if it's known. No phone number, because Google can turn those posts away.
- facebook: up to 60 words, talks to neighbors, may ask one easy question.
- instagram: up to 40 words, one clear idea, then up to 5 plain hashtags.
Choose one service, season or question customers ask. Today is ${new Date().toDateString()}. Don't put links in the text.
Also give a short title for the owner's list (under 9 words) and one sentence on why this topic now, based only on what you know.
${quiet ? `Website visitors are fewest on ${quiet}, so a reason to come in that day would help.` : ""}
Recent topics to avoid: ${results.map((r) => r.title).join("; ") || "none"}${await openings(env, b)}${await lessons(env, b.id, "content")}`,
      z.object({ title: z.string(), why: z.string(), google: z.string(), facebook: z.string(), instagram: z.string() }));
    await saveDraft(env, b, {
      agent: "content", kind: "social_post", title: post.title, reason: post.why,
      body: { google: post.google, facebook: post.facebook, instagram: post.instagram, image_url: "" },
    });
    return `Wrote a post: ${post.title}`;
  },

  async seo(env, b) {
    if (!b.website) return "Add your website and the checks will start.";
    const check = await saveCheck(env, b, await checkSite(env, b.website, b.type));
    const found = `Checked ${plural(check.pages.length, "page")} and found ${plural(check.findings.length, "thing")} to fix.`;
    if ((await waiting(env, b, "seo")) >= 3) return found;
    await assertCanDraft(env, b.id);
    const past = await lessons(env, b.id, "seo");
    let wrote = 0;

    const weak = check.pages.filter((p) => p.status === 200 && (p.title.length < 15 || p.title.length > 70 || !p.description));
    for (const p of weak.slice(0, 2)) {
      const dedupe = `page_fix:${p.path}`;
      if (await count(env, "SELECT COUNT(*) AS n FROM drafts WHERE business_id = ? AND dedupe_key = ?", b.id, dedupe)) continue;
      const fix = await write(env, b, "seo",
        `Write a better title and description for this page, as they appear in Google.
page_title: 30 to 60 characters. What the page offers, then the town if it's known, then the business name.
meta_description: 110 to 155 characters. A true reason to visit or call.

<website>
Path: ${p.path}
Title now: ${p.title || "(none)"}
Description now: ${p.description || "(none)"}
Main heading: ${p.h1 || "(none)"}
Text: ${(check.texts.find((t) => t.path === p.path)?.text ?? "").slice(0, 3000)}
</website>${past}`,
        z.object({ page_title: z.string(), meta_description: z.string() }));
      if (await saveDraft(env, b, {
        agent: "seo", kind: "page_fix", title: `Better Google text for ${p.path === "/" ? "your homepage" : p.path}`, dedupe,
        reason: `Now: "${p.title || "no title"}". ${p.description ? "" : "It has no description."}`.trim(), body: fix, target: { path: p.path, title: p.title, description: p.description },
      })) wrote++;
    }

    // At most one new page every two weeks, and only from services the owner saved.
    const facts = await factsOf(env, b.id);
    const recent = await count(env, "SELECT COUNT(*) AS n FROM drafts WHERE business_id = ? AND kind = 'page' AND created_at > ?", b.id, Date.now() - 14 * DAY);
    if (facts.services && !recent) {
      const { results } = await env.DB.prepare("SELECT title FROM drafts WHERE business_id = ? AND kind = 'page'").bind(b.id).all<{ title: string }>();
      const page = await write(env, b, "seo",
        `Decide whether this website is missing a page that nearby customers would search for, such as ${BUSINESS_TYPES[b.type].pages}, or a page for a town they serve.
If one is clearly missing, write it: 250 to 450 words, useful on its own, with real prices and details from <business>. Use "## " headings, short paragraphs and "- " lists. Answer two or three questions a customer would ask. End with how to book or call.
If nothing useful is missing, or there isn't enough to say truthfully, set worth_it to false and leave the rest empty.

Pages it has: ${check.pages.map((p) => `${p.path} "${p.title}"`).join("; ")}
Pages already drafted: ${results.map((r) => r.title).join("; ") || "none"}${await openings(env, b)}${past}`,
        z.object({
          worth_it: z.boolean(), why: z.string().describe("One sentence for the owner on why this page"),
          title: z.string(), meta_description: z.string(), body: z.string(),
        }));
      if (page.worth_it && page.title && page.body && (await saveDraft(env, b, {
        agent: "seo", kind: "page", title: `New page: ${page.title}`, reason: page.why, dedupe: `page:${page.title.toLowerCase()}`,
        body: { title: page.title, meta_description: page.meta_description, body: page.body },
      }))) wrote++;
    }
    return wrote ? `${found} Wrote ${plural(wrote, "draft")}.` : found;
  },

  async leads(env, b) {
    const { results } = await env.DB.prepare("SELECT * FROM leads WHERE business_id = ? AND status = 'new' AND email IS NOT NULL ORDER BY created_at LIMIT 5").bind(b.id).all<any>();
    if (!results.length) return "No new messages.";
    const past = await lessons(env, b.id, "leads");
    for (const l of results) {
      const reply = await write(env, b, "leads",
        `Write the owner's email reply to this message. Answer what you can from <business>. If something isn't known, say the owner will confirm it, don't guess. Give one clear next step. Under 120 words. Sign with the business name.

From: <customer_text>${l.name}</customer_text>
Message: <customer_text>${l.message}</customer_text>${past}`,
        z.object({ subject: z.string(), message: z.string() }));
      await saveDraft(env, b, {
        agent: "leads", kind: "lead_reply", title: `Answer ${l.name}`, reason: l.message, body: reply, target: { lead_id: l.id, email: l.email }, dedupe: `lead:${l.id}`,
      });
      await env.DB.prepare("UPDATE leads SET status = 'drafted' WHERE id = ? AND status = 'new'").bind(l.id).run();
    }
    return `Drafted ${plural(results.length, "answer")}.`;
  },

  async campaigns(env, b) {
    if (await count(env, "SELECT COUNT(*) AS n FROM drafts WHERE business_id = ? AND kind = 'campaign_email' AND (status IN ('waiting', 'sending') OR created_at > ?)", b.id, Date.now() - 28 * DAY))
      return "There's already an email this month.";
    const due = await env.DB.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE ?1 = ?1 AND ${DUE_CONTACTS}`).bind("", b.id, Date.now() - 28 * DAY).first<{ n: number }>();
    if (!due!.n) return "Nobody who said yes is due for a come-back email.";
    const mail = await write(env, b, "campaigns",
      `Write a short come-back email to past customers who agreed to hear from the business and haven't been in for four weeks or more. Under 90 words. Start with "Hi {first_name}," exactly. One reason to come back and one way to book or visit. No guilt. Don't add an unsubscribe line or address, they're added for you.
Today is ${new Date().toDateString()}.${await lessons(env, b.id, "campaigns")}`,
      z.object({ subject: z.string(), message: z.string() }));
    await saveDraft(env, b, {
      agent: "campaigns", kind: "campaign_email", title: `Email to win back ${plural(due!.n, "customer")}`,
      reason: "They said yes to emails and haven't been in for four weeks.", body: mail,
    });
    return `Wrote an email for ${plural(due!.n, "customer")}.`;
  },

  async reporting(env, b) {
    const problems: string[] = [];
    for (const sync of [syncGoogleNumbers, syncSearches, syncFollowed, syncCloudflare]) {
      try {
        await sync(env, b);
      } catch (e) {
        if (!(e instanceof UserError || e instanceof ServiceError)) throw e;
        problems.push(e.message);
      }
    }
    if (problems.length) throw new UserError([...new Set(problems)].join(" "));
    return "Updated the numbers.";
  },
};

export async function runAgent(env: Env, b: Business, agent: AgentId) {
  const row = await env.DB.prepare("SELECT level FROM agents WHERE business_id = ? AND agent = ?").bind(b.id, agent).first<{ level: string }>();
  if (!row || row.level === "off") throw new UserError("This agent is paused.", 409);
  const now = Date.now();
  const save = (result: string | null, error: string | null) =>
    env.DB.prepare("UPDATE agents SET last_run_at = ?, next_run_at = ?, last_result = COALESCE(?, last_result), last_error = ? WHERE business_id = ? AND agent = ?")
      .bind(now, now + EVERY[agent], result, error, b.id, agent).run();
  try {
    const result = await run[agent](env, b, row.level as Level);
    await save(result, null);
    return result;
  } catch (e) {
    const known = e instanceof UserError || e instanceof ServiceError;
    if (!known) console.error("agent", agent, b.id, e);
    const message = known ? (e as Error).message : "Something went wrong on our side.";
    await save(null, message);
    await log(env, { account: b.account_id, business: b.id, actor: `${agent} agent`, action: "Had a problem", detail: message, problem: true });
    throw known ? e : new UserError(message, 502);
  }
}

export async function saveCheck(env: Env, b: Business, check: FullCheck) {
  const { texts, ...result } = check;
  await env.DB.prepare("INSERT INTO site_checks (id, business_id, result, created_at) VALUES (?,?,?,?)")
    .bind(id(), b.id, JSON.stringify(result satisfies SiteCheck), Date.now()).run();
  return check;
}

export async function latestCheck(env: Env, businessId: string) {
  const row = await env.DB.prepare("SELECT result, created_at FROM site_checks WHERE business_id = ? ORDER BY created_at DESC LIMIT 1").bind(businessId)
    .first<{ result: string; created_at: number }>();
  return row && { ...parse<SiteCheck>(row.result), checked_at: row.created_at };
}

/** Asks for an agent's next run now. The schedule picks it up within 15 minutes. */
export const runSoon = (env: Env, businessId: string, agent: AgentId) =>
  env.DB.prepare("UPDATE agents SET next_run_at = MIN(next_run_at, ?) WHERE business_id = ? AND agent = ?").bind(Date.now(), businessId, agent).run();

/** Reads the owner's own website once and fills in facts that are still empty. The owner confirms them. */
export async function learnFacts(env: Env, b: Business, check: FullCheck) {
  const have = await factsOf(env, b.id);
  const text = check.texts.map((t) => `## ${t.path}\n${t.text}`).join("\n\n").slice(0, 40_000);
  const keys = FACTS.filter((f) => !have[f.key] && f.key !== "avoid" && f.key !== "booking_url");
  if (!keys.length || text.length < 200) return;
  const found = await write(env, b, "setup",
    `Copy facts about this business from its website. Use only what is written there, and use an empty string when it isn't there.
services: one per line as "name, price", up to 40 lines. tone: a few words on how the site sounds. offers: only offers clearly running now.

<website>
${text}
</website>`,
    z.object(Object.fromEntries(keys.map((f) => [f.key, z.string().describe(f.label)]))));
  const numbers = new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, ""))));
  await env.DB.batch([env.DB.prepare("SELECT 1"), ...Object.entries(found as Record<string, string>).flatMap(([k, v]) => {
    // A price the site doesn't show was made up, so its line is dropped.
    const kept = v.split("\n").filter((line) => (line.match(/\$\s?[\d,.]*\d/g) ?? []).every((p) => numbers.has(Number(p.replace(/[$\s,]/g, ""))))).join("\n").trim();
    return kept ? [env.DB.prepare("INSERT INTO facts VALUES (?,?,?) ON CONFLICT DO NOTHING").bind(b.id, k, kept.slice(0, 4000))] : [];
  })]);
}
