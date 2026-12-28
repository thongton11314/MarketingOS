import { Hono } from "hono";
import { AGENT_IDS, AGENTS, type AgentId, BUSINESS_TYPES, type BusinessType, type FactKey, FACTS } from "../shared/catalog";
import { addAgents, latestCheck, learnFacts, runAgent, runSoon, saveCheck } from "./agents";
import { accountFor, type App, businessFor, checkCode, currentUser, draftFor, isAdmin, isPrivate, sameOrigin, sendCode, signedIn, signOut } from "./auth";
import { connectCloudflare } from "./connectors/cloudflare";
import { chooseLocation, googleReady } from "./connectors/google";
import { choosePage, metaReady } from "./connectors/meta";
import { getConnection, type Provider } from "./connectors/store";
import { connectWordpress } from "./connectors/wordpress";
import { approveDraft, canUndo, editDraft, goesTo, rewriteDraft, undoDraft, wentTo } from "./drafts";
import { emailReady, sendEmail, validEmail } from "./email";
import { type Draft, type Env, UserError } from "./env";
import { publicUrl } from "./http";
import { outsideNumbers, websiteNumbers } from "./insights";
import { addCompetitor, type CompetitorResult, MAX_COMPETITORS, MAX_SEARCHES, ratings, runMarket, saveSearches, searchPlaces, seedSearches } from "./market";
import { checkSite } from "./sitecheck";
import { DAY, factsOf, id, log, monthStart, parse, randomToken, rateLimit, setting, validTimezone } from "./util";

export const api = new Hono<App>();
api.use("*", sameOrigin);

const body = async (c: any): Promise<Record<string, any>> => {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== "object") throw new UserError("Something was missing. Try again.");
  return b;
};
const text = (v: unknown, name: string, max: number, required = true) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (required && !s) throw new UserError(`${name} can't be empty.`);
  if (s.length > max) throw new UserError(`${name} is too long.`);
  return s;
};
const typeOf = (v: unknown): BusinessType => (typeof v === "string" && Object.hasOwn(BUSINESS_TYPES, v) ? (v as BusinessType) : "other");
const pick = <T extends string>(v: unknown, from: readonly T[], what: string): T => {
  if (!from.includes(v as T)) throw new UserError(`Choose ${what}.`);
  return v as T;
};

// ---- Open to everyone

api.get("/config", (c) => c.json({
  google: googleReady(c.env), meta: metaReady(c.env), email: emailReady(c.env) || c.env.DEV_MODE === "1",
  writing: Boolean(c.env.ANTHROPIC_API_KEY), local: c.env.DEV_MODE === "1", private: isPrivate(c.env),
}));

api.post("/report", async (c) => {
  if (isPrivate(c.env) && !(await currentUser(c))) throw new UserError("This is a private test. Log in first.", 401);
  const b = await body(c);
  await rateLimit(c.env, `report:${c.req.header("cf-connecting-ip") ?? "local"}`, 10, 3_600_000);
  const { texts: _, ...check } = await checkSite(c.env, text(b.url, "The web address", 300), b.type ? typeOf(b.type) : undefined);
  return c.json(check);
});

api.post("/auth/code", async (c) => c.json(await sendCode(c, (await body(c)).email)));
api.post("/auth/verify", async (c) => {
  const b = await body(c);
  await checkCode(c, b.email, b.code);
  return c.json({ ok: true });
});
api.post("/auth/logout", async (c) => { await signOut(c); return c.json({ ok: true }); });

// ---- Signed in

api.use("*", signedIn);

api.get("/me", async (c) => {
  const user = c.get("user");
  const [businesses, accounts] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT b.id, b.name, b.type, b.website, b.account_id, m.role FROM businesses b JOIN members m ON m.account_id = b.account_id WHERE m.user_id = ? ORDER BY b.created_at").bind(user.id),
    c.env.DB.prepare("SELECT a.id, a.closes_at, m.role FROM accounts a JOIN members m ON m.account_id = a.id WHERE m.user_id = ? ORDER BY m.role = 'owner' DESC, m.created_at").bind(user.id),
    c.env.DB.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(Date.now(), user.id),
  ]);
  return c.json({ email: user.email, name: user.name, checkin: Boolean(user.checkin), admin: isAdmin(c.env, user.email), businesses: businesses!.results, accounts: accounts!.results });
});

api.patch("/me", async (c) => {
  await c.env.DB.prepare("UPDATE users SET checkin = ? WHERE id = ?").bind((await body(c)).checkin ? 1 : 0, c.get("user").id).run();
  return c.json({ ok: true });
});

api.post("/businesses", async (c) => {
  const b = await body(c);
  const user = c.get("user");
  const env = c.env;
  await rateLimit(env, `add:${user.id}`, 10, DAY);
  const type = typeOf(b.type);
  const check = b.website ? await checkSite(env, text(b.website, "The web address", 300), type) : null;
  const name = text(b.name || check?.name, "The business name", 80);

  const owned = await env.DB.prepare("SELECT m.account_id AS id, a.closes_at FROM members m JOIN accounts a ON a.id = m.account_id WHERE user_id = ? AND role = 'owner' ORDER BY m.created_at LIMIT 1")
    .bind(user.id).first<{ id: string; closes_at: number | null }>();
  if (owned?.closes_at) throw new UserError("Your account is closing. Keep it first, then add a business.", 409);
  const accountId = owned?.id ?? id();
  if (!owned)
    await env.DB.batch([
      env.DB.prepare("INSERT INTO accounts (id, created_at) VALUES (?,?)").bind(accountId, Date.now()),
      env.DB.prepare("INSERT INTO members (account_id, user_id, role, created_at) VALUES (?,?,'owner',?)").bind(accountId, user.id, Date.now()),
    ]);
  const business = {
    id: id(), account_id: accountId, name, type, website: check?.url ?? null, host: check?.host ?? null,
    timezone: validTimezone(b.timezone), tag_key: randomToken(12), tag_seen_at: null, created_at: Date.now(),
  };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO businesses (id, account_id, name, type, website, host, timezone, tag_key, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(business.id, accountId, name, type, business.website, business.host, business.timezone, business.tag_key, business.created_at),
    ...Object.entries(check?.facts ?? {}).map(([k, v]) => env.DB.prepare("INSERT INTO facts VALUES (?,?,?)").bind(business.id, k, v)),
  ]);
  await addAgents(env, business.id);
  await log(env, { account: accountId, business: business.id, actor: user.email, action: "Added", detail: name });
  if (check) {
    await saveCheck(env, business, check);
    // Nice to have. Without it the owner types the facts in.
    await learnFacts(env, business, check).catch((e) => { if (!(e instanceof UserError)) console.error("learn", e); });
  }
  return c.json({ id: business.id });
});

api.get("/businesses/:id", async (c) => {
  const b = await businessFor(c, "staff");
  const [facts, agents, connections] = await Promise.all([
    factsOf(c.env, b.id),
    c.env.DB.prepare("SELECT agent, level, last_run_at, last_result, last_error, next_run_at FROM agents WHERE business_id = ?").bind(b.id).all(),
    c.env.DB.prepare("SELECT provider, status, label, meta, error FROM connections WHERE business_id = ?").bind(b.id).all<any>(),
  ]);
  return c.json({
    id: b.id, name: b.name, type: b.type, website: b.website, timezone: b.timezone, role: b.role, tagKey: b.tag_key, tagSeenAt: b.tag_seen_at,
    facts, agents: agents.results,
    connections: connections.results.map((x) => {
      const meta = JSON.parse(x.meta);
      const choices = meta.locations?.map((l: any) => ({ id: l.location, name: l.title, place: l.place })) ?? meta.pages?.map((p: any) => ({ id: p.id, name: p.name, place: p.instagram ? "With Instagram" : "" }));
      return { provider: x.provider, status: x.status, label: x.label, error: x.error, instagram: Boolean(meta.instagram), choices: x.status === "choose" ? choices : undefined };
    }),
  });
});

api.patch("/businesses/:id", async (c) => {
  const b = await businessFor(c, "manager");
  const input = await body(c);
  if (input.facts !== undefined) {
    const known = new Set<string>(FACTS.map((f) => f.key));
    const rows = Object.entries(input.facts as Record<string, unknown>).filter(([k]) => known.has(k)).map(([k, v]) => {
      const label = FACTS.find((f) => f.key === k)!.label;
      let value = text(v, label, 6000, false);
      if (value && k === "email") value = validEmail(value);
      if (value && k === "booking_url") value = publicUrl(c.env, value).href;
      return [k as FactKey, value] as const;
    });
    if (rows.length)
      await c.env.DB.batch(rows.map(([k, v]) => v
        ? c.env.DB.prepare("INSERT INTO facts VALUES (?,?,?) ON CONFLICT DO UPDATE SET value = excluded.value").bind(b.id, k, v)
        : c.env.DB.prepare("DELETE FROM facts WHERE business_id = ? AND key = ?").bind(b.id, k)));
  }
  if (input.name !== undefined) b.name = text(input.name, "The name", 80);
  if (input.type !== undefined) b.type = typeOf(input.type);
  if (input.name !== undefined || input.type !== undefined)
    await c.env.DB.prepare("UPDATE businesses SET name = ?, type = ? WHERE id = ?").bind(b.name, b.type, b.id).run();
  await seedSearches(c.env, b);
  if (input.website !== undefined) {
    const check = await checkSite(c.env, text(input.website, "The web address", 300), b.type);
    await c.env.DB.prepare("UPDATE businesses SET website = ?, host = ?, place_id = NULL WHERE id = ?").bind(check.url, check.host, b.id).run();
    await saveCheck(c.env, b, check);
  }
  return c.json({ ok: true });
});

api.delete("/businesses/:id", async (c) => {
  const b = await businessFor(c, "owner");
  if ((await body(c)).name !== b.name) throw new UserError("Type the business name to remove it.");
  await c.env.DB.prepare("DELETE FROM businesses WHERE id = ?").bind(b.id).run();
  await log(c.env, { account: b.account_id, actor: c.get("user").email, action: "Removed", detail: b.name });
  return c.json({ ok: true });
});

api.patch("/businesses/:id/agents/:agent", async (c) => {
  const b = await businessFor(c, "manager");
  const agent = pick(c.req.param("agent"), AGENT_IDS, "an agent");
  const level = pick((await body(c)).level, ["off", "ask", "easy"] as const, "a level");
  if (level === "easy") {
    if (!AGENTS[agent].easy) throw new UserError("This agent always asks first.");
    if (b.role !== "owner") throw new UserError("Only the owner can let an agent work alone.", 403);
  }
  await c.env.DB.prepare("UPDATE agents SET level = ? WHERE business_id = ? AND agent = ?").bind(level, b.id, agent).run();
  await log(c.env, { account: b.account_id, business: b.id, actor: c.get("user").email, action: "Changed an agent", detail: `${AGENTS[agent].name}: ${{ off: "paused", ask: "asks first", easy: "does easy jobs alone" }[level]}` });
  return c.json({ ok: true });
});

api.post("/businesses/:id/agents/:agent/run", async (c) => {
  const b = await businessFor(c, "manager");
  const agent = pick(c.req.param("agent"), AGENT_IDS, "an agent") as AgentId;
  await rateLimit(c.env, `run:${b.id}`, 20, 3_600_000);
  return c.json({ result: await runAgent(c.env, b, agent) });
});

// ---- Drafts

type Listed = Draft & { business: string; connected: string; tag_seen_at: number | null };
const showDraft = (d: Listed) => ({
  id: d.id, businessId: d.business_id, business: d.business, agent: d.agent, kind: d.kind, title: d.title, reason: d.reason,
  body: parse(d.body), target: parse(d.target), checks: parse(d.checks), status: d.status, error: d.error, canUndo: canUndo(d),
  link: (parse<any>(d.refs).link as string | undefined) ?? null, goes: goesTo(d, parse(d.connected)), went: wentTo(d), createdAt: d.created_at, decidedAt: d.decided_at, decidedBy: d.decided_by,
});

/** What a new or reworded page has brought in since it went live, when the website tag is there to count it. */
async function pageResults(env: Env, d: Listed) {
  const link = parse<any>(d.refs).link;
  const path = d.kind === "page_fix" ? parse<any>(d.target).path : d.kind === "page" && link ? new URL(link).pathname : null;
  if (!path || d.status !== "published" || !d.tag_seen_at) return null;
  return env.DB.prepare("SELECT COUNT(DISTINCT day || visitor) AS visits, COALESCE(SUM(type <> 'view'), 0) AS taps FROM events WHERE business_id = ? AND path = ? AND created_at >= ?")
    .bind(d.business_id, path.replace(/(.)\/$/, "$1"), d.decided_at).first<{ visits: number; taps: number }>();
}

/** One list for every business this person works with, or for one of them. */
api.get("/drafts", async (c) => {
  const only = c.req.query("business") ?? null;
  const open = c.req.query("view") !== "history";
  const { results } = await c.env.DB.prepare(
    `SELECT d.*, b.name AS business, b.tag_seen_at, (SELECT json_group_object(provider, json_extract(meta, '$.instagram')) FROM connections c WHERE c.business_id = b.id AND c.status = 'connected') AS connected FROM drafts d JOIN businesses b ON b.id = d.business_id JOIN members m ON m.account_id = b.account_id
     WHERE m.user_id = ?1 AND (?2 IS NULL OR d.business_id = ?2)
       AND d.status IN (${open ? "'waiting', 'ready', 'failed', 'publishing'" : "'published', 'sending', 'rejected', 'undone'"})
     ORDER BY ${open ? "d.status = 'failed' DESC, d.kind = 'lead_reply' DESC, d.status = 'ready' DESC, d.created_at DESC" : "d.decided_at DESC"} LIMIT 100`,
  ).bind(c.get("user").id, only).all<Listed>();
  return c.json(await Promise.all(results.map(async (d) => ({ ...showDraft(d), since: open ? null : await pageResults(c.env, d) }))));
});

api.patch("/drafts/:draft", async (c) => {
  const { draft, business } = await draftFor(c);
  await editDraft(c.env, business, draft, (await body(c)).body);
  return c.json({ ok: true });
});

api.post("/drafts/:draft/:action", async (c) => {
  const action = pick(c.req.param("action"), ["approve", "reject", "rewrite", "undo", "posted"] as const, "an action");
  const { draft, business } = await draftFor(c);
  const by = c.get("user").email;
  const b = await body(c);
  if (action === "approve") return c.json({ status: await approveDraft(c.env, business, draft, by) });
  if (action === "undo") return c.json({ status: "undone", left: await undoDraft(c.env, business, draft, by) });
  if (action === "rewrite") {
    await rateLimit(c.env, `rewrite:${business.id}`, 30, 3_600_000);
    await rewriteDraft(c.env, business, draft, text(b.note, "The note", 500, false));
    return c.json({ status: "waiting" });
  }
  if (action === "reject" && draft.status === "failed" && wentTo(draft)) {
    // Part of it is live, so it stays in the history where it can be undone.
    const r = await c.env.DB.prepare("UPDATE drafts SET status = 'published', error = ? WHERE id = ? AND status = 'failed'").bind(`This went out on ${wentTo(draft)} only.`, draft.id).run();
    if (!r.meta.changes) throw new UserError("This was already handled.", 409);
    await log(c.env, { account: business.account_id, business: business.id, actor: by, action: "Kept what went out", detail: draft.title });
    return c.json({ status: "published" });
  }
  const [to, from] = action === "posted" ? ["published", "ready"] : ["rejected", "waiting"];
  const r = await c.env.DB.prepare(
    `UPDATE drafts SET status = ?1, reject_reason = ?2, decided_at = ?3, decided_by = ?4 WHERE id = ?5 AND (status = ?6 OR (?1 = 'rejected' AND status IN ('failed', 'ready')))`,
  ).bind(to, action === "reject" ? text(b.reason, "The reason", 300, false) : null, Date.now(), by, draft.id, from).run();
  if (!r.meta.changes) throw new UserError("This was already handled.", 409);
  if (action === "posted" && draft.kind === "review_reply")
    await c.env.DB.prepare("UPDATE reviews SET reply = ? WHERE id = ?").bind(parse<any>(draft.body).reply, parse<any>(draft.target).review_id).run();
  if (draft.kind === "lead_reply" && action === "reject")
    await c.env.DB.prepare("UPDATE leads SET status = 'closed' WHERE id = ?").bind(parse<any>(draft.target).lead_id).run();
  await log(c.env, { account: business.account_id, business: business.id, actor: by, action: action === "posted" ? "Posted by hand" : "Rejected", detail: draft.title });
  return c.json({ status: to });
});

// ---- Numbers

api.get("/businesses/:id/insights", async (c) => {
  const b = await businessFor(c, "staff");
  const days = pick(c.req.query("days") ?? "28", ["7", "28", "90"] as const, "a period");
  const [site, google, cloudflare, googleAi, searches, check, scores, reviews, open] = await Promise.all([
    websiteNumbers(c.env, b, Number(days)),
    outsideNumbers(c.env, b, "google", 28),
    outsideNumbers(c.env, b, "cloudflare", 14),
    outsideNumbers(c.env, b, "google_ai", 28),
    c.env.DB.prepare("SELECT term, clicks, impressions, position, previous_position FROM search_terms WHERE business_id = ? ORDER BY clicks DESC, impressions DESC LIMIT 25").bind(b.id).all(),
    latestCheck(c.env, b.id),
    c.env.DB.prepare("SELECT json_extract(result, '$.score') AS score, created_at FROM site_checks WHERE business_id = ? ORDER BY created_at DESC LIMIT 2").bind(b.id).all<{ score: number; created_at: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n, AVG(rating) AS average, SUM(reply IS NULL) AS unanswered FROM reviews WHERE business_id = ?").bind(b.id).first<any>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM drafts WHERE business_id = ? AND status = 'waiting'").bind(b.id).first<{ n: number }>(),
  ]);
  return c.json({ tagSeenAt: b.tag_seen_at, site, google, cloudflare, googleAi, searches: searches.results, check, scoreBefore: scores.results[1]?.score ?? null, reviews, waiting: open!.n });
});

// ---- Searches, AI answers and competitors

api.get("/businesses/:id/market", async (c) => {
  const b = await businessFor(c, "staff");
  const [searches, answers, competitors, next] = await Promise.all([
    searchPlaces(c.env, b.id),
    c.env.DB.prepare("SELECT term, answer, sources, named, created_at FROM ai_answers WHERE business_id = ? ORDER BY created_at DESC LIMIT 30").bind(b.id).all<any>(),
    c.env.DB.prepare("SELECT id, name, website, result, problem, checked_at FROM competitors WHERE business_id = ? AND hidden = 0 ORDER BY checked_at").bind(b.id).all<any>(),
    c.env.DB.prepare("SELECT market_at FROM businesses WHERE id = ?").bind(b.id).first<{ market_at: number }>(),
  ]);
  const byTerm = Map.groupBy(answers.results, (a) => a.term as string);
  return c.json({
    searches, maxSearches: MAX_SEARCHES, maxCompetitors: MAX_COMPETITORS, nextAt: next!.market_at || null, ratings: Boolean(c.env.GOOGLE_PLACES_KEY),
    answers: [...byTerm.values()].map(([now, before]) => ({ ...now, sources: parse(now.sources), named: Boolean(now.named), before: before ? Boolean(before.named) : null })),
    competitors: competitors.results.map((x) => ({ ...x, result: x.result && parse<CompetitorResult>(x.result) })),
  });
});

api.get("/businesses/:id/ratings", async (c) => {
  const b = await businessFor(c, "staff");
  await rateLimit(c.env, `ratings:${b.id}`, 30, DAY);
  return c.json(await ratings(c.env, b));
});

api.post("/businesses/:id/market/run", async (c) => {
  const b = await businessFor(c, "manager");
  await rateLimit(c.env, `market:${b.id}`, 3, 7 * DAY);
  return c.json({ result: await runMarket(c.env, b) });
});

api.post("/businesses/:id/searches", async (c) => {
  const b = await businessFor(c, "manager");
  await saveSearches(c.env, b, (await body(c)).terms);
  // Google keeps the history, so a new search fills in right away.
  await runAgent(c.env, b, "reporting").catch(() => {});
  return c.json({ ok: true });
});

api.post("/businesses/:id/competitors", async (c) => {
  const b = await businessFor(c, "manager");
  await rateLimit(c.env, `competitor:${b.id}`, 20, DAY);
  await addCompetitor(c.env, b, text((await body(c)).website, "The web address", 300));
  return c.json({ ok: true });
});

api.delete("/businesses/:id/competitors/:competitor", async (c) => {
  const b = await businessFor(c, "manager");
  await c.env.DB.prepare("UPDATE competitors SET hidden = 1 WHERE id = ? AND business_id = ?").bind(c.req.param("competitor"), b.id).run();
  return c.json({ ok: true });
});

// ---- Reviews typed in by hand, for before Google is connected

api.get("/businesses/:id/reviews", async (c) => {
  const b = await businessFor(c, "staff");
  return c.json((await c.env.DB.prepare("SELECT id, source, author, rating, text, reply, reviewed_at FROM reviews WHERE business_id = ? ORDER BY reviewed_at DESC LIMIT 50").bind(b.id).all()).results);
});

api.post("/businesses/:id/reviews", async (c) => {
  const b = await businessFor(c, "manager");
  const r = await body(c);
  const rating = Number(r.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new UserError("Choose 1 to 5 stars.");
  const reviewId = id();
  await c.env.DB.prepare("INSERT INTO reviews (id, business_id, source, external_id, author, rating, text, reviewed_at) VALUES (?,?,'typed',?,?,?,?,?)")
    .bind(reviewId, b.id, reviewId, text(r.author, "The name", 80), rating, text(r.text, "The review", 4000, false), Date.now()).run();
  return c.json({ result: await runAgent(c.env, b, "reviews") });
});

// ---- Customers

api.get("/businesses/:id/customers", async (c) => {
  const b = await businessFor(c, "staff");
  const [leads, contacts, totals] = await Promise.all([
    c.env.DB.prepare(
      `SELECT l.*, d.id AS draft_id FROM leads l LEFT JOIN drafts d ON d.business_id = l.business_id AND d.dedupe_key = 'lead:' || l.id AND d.status IN ('waiting', 'failed')
       WHERE l.business_id = ? ORDER BY l.status IN ('new', 'drafted') DESC, l.created_at DESC LIMIT 50`).bind(b.id).all(),
    c.env.DB.prepare("SELECT id, name, email, consent, consent_source, consent_at, last_visit_at FROM contacts WHERE business_id = ? ORDER BY created_at DESC LIMIT 200").bind(b.id).all(),
    c.env.DB.prepare("SELECT COUNT(*) AS everyone, COALESCE(SUM(consent), 0) AS yes, COALESCE(SUM(consent AND last_visit_at < ?), 0) AS due FROM contacts WHERE business_id = ?").bind(Date.now() - 28 * DAY, b.id).first(),
  ]);
  return c.json({ leads: leads.results, contacts: contacts.results, totals });
});

api.post("/businesses/:id/leads", async (c) => {
  const b = await businessFor(c, "staff");
  const l = await body(c);
  await c.env.DB.prepare("INSERT INTO leads (id, business_id, name, email, message, source, created_at) VALUES (?,?,?,?,?,'Typed in',?)")
    .bind(id(), b.id, text(l.name, "The name", 80), validEmail(l.email), text(l.message, "The message", 2000), Date.now()).run();
  return c.json({ result: await runAgent(c.env, b, "leads") });
});

/** Adds or updates a contact. A yes needs the owner to say how the customer gave it. */
api.post("/businesses/:id/contacts", async (c) => {
  const b = await businessFor(c, "staff");
  const p = await body(c);
  const email = validEmail(p.email);
  const consent = p.consent === true;
  const source = consent ? text(p.source, "How they said yes", 100) : "Changed by the business";
  const visited = p.lastVisit ? Date.parse(String(p.lastVisit)) : null;
  if (visited !== null && !(visited <= Date.now())) throw new UserError("Check the date of the last visit.");
  const old = await c.env.DB.prepare("SELECT consent, consent_source FROM contacts WHERE business_id = ? AND email = ?").bind(b.id, email).first<{ consent: number; consent_source: string | null }>();
  if (consent && old && !old.consent && old.consent_source === "Unsubscribe link") throw new UserError("They unsubscribed themselves. Only they can say yes again, through your contact form.", 409);
  await c.env.DB.prepare(
    `INSERT INTO contacts (id, business_id, name, email, consent, consent_source, consent_at, unsubscribe_token, last_visit_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT (business_id, email) DO UPDATE SET name = excluded.name, last_visit_at = COALESCE(excluded.last_visit_at, last_visit_at),
       consent_source = CASE WHEN consent <> excluded.consent THEN excluded.consent_source ELSE consent_source END,
       consent_at = CASE WHEN consent <> excluded.consent THEN excluded.consent_at ELSE consent_at END, consent = excluded.consent`,
  ).bind(id(), b.id, text(p.name, "The name", 80), email, consent ? 1 : 0, consent ? source : null, Date.now(), randomToken(24), visited, Date.now()).run();
  if (Boolean(old?.consent) !== consent)
    await c.env.DB.prepare("INSERT INTO consent_log VALUES (?,?,?,?,?,?)").bind(id(), b.id, email, consent ? 1 : 0, source, Date.now()).run();
  return c.json({ ok: true });
});

api.post("/businesses/:id/contacts/:contact/visit", async (c) => {
  const b = await businessFor(c, "staff");
  await c.env.DB.prepare("UPDATE contacts SET last_visit_at = ? WHERE id = ? AND business_id = ?").bind(Date.now(), c.req.param("contact"), b.id).run();
  return c.json({ ok: true });
});

// ---- Connections

api.post("/businesses/:id/connections/:provider", async (c) => {
  const b = await businessFor(c, "owner");
  const provider = pick(c.req.param("provider"), ["google", "meta", "cloudflare", "wordpress"] as const, "a connection") as Provider;
  const p = await body(c);
  await rateLimit(c.env, `connect:${b.id}`, 30, 3_600_000);
  if (provider === "cloudflare") await connectCloudflare(c.env, b, text(p.token, "The key", 300));
  else if (provider === "wordpress") await connectWordpress(c.env, b, text(p.site, "The address", 300, false), text(p.user, "The user name", 100), text(p.password, "The application password", 200));
  else {
    const conn = await getConnection<any>(c.env, b.id, provider);
    if (conn?.status !== "choose") throw new UserError("Sign in first.");
    await (provider === "google" ? chooseLocation : choosePage)(c.env, conn, text(p.choice, "Your choice", 200));
  }
  await log(c.env, { account: b.account_id, business: b.id, actor: c.get("user").email, action: "Connected", detail: provider });
  // Bring the numbers in now instead of tomorrow. The connection itself is already saved.
  await runAgent(c.env, b, "reporting").catch(() => {});
  if (provider === "google") await runSoon(c.env, b.id, "reviews");
  return c.json({ ok: true });
});

api.delete("/businesses/:id/connections/:provider", async (c) => {
  const b = await businessFor(c, "owner");
  await c.env.DB.prepare("DELETE FROM connections WHERE business_id = ? AND provider = ?").bind(b.id, c.req.param("provider")).run();
  await log(c.env, { account: b.account_id, business: b.id, actor: c.get("user").email, action: "Disconnected", detail: c.req.param("provider") });
  return c.json({ ok: true });
});

// ---- People and account

api.get("/accounts/:account/people", async (c) => {
  const a = await accountFor(c, "staff");
  const [people, invites] = await Promise.all([
    c.env.DB.prepare("SELECT u.id, u.email, u.name, m.role, u.last_seen_at FROM members m JOIN users u ON u.id = m.user_id WHERE m.account_id = ? ORDER BY m.created_at").bind(a.id).all(),
    c.env.DB.prepare("SELECT id, email, role FROM invites WHERE account_id = ? AND expires_at > ?").bind(a.id, Date.now()).all(),
  ]);
  return c.json({ people: people.results, invites: invites.results });
});

api.post("/accounts/:account/invites", async (c) => {
  const a = await accountFor(c, "owner");
  const b = await body(c);
  const email = validEmail(b.email);
  const role = pick(b.role, ["manager", "staff"] as const, "a role");
  await rateLimit(c.env, `invite:${a.id}`, 20, DAY);
  const already = await c.env.DB.prepare("SELECT 1 FROM members m JOIN users u ON u.id = m.user_id WHERE m.account_id = ? AND u.email = ?").bind(a.id, email).first();
  if (already) throw new UserError("They're already on your team.");
  await c.env.DB.prepare("INSERT INTO invites (id, account_id, email, role, expires_at, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT (account_id, email) DO UPDATE SET role = excluded.role, expires_at = excluded.expires_at")
    .bind(id(), a.id, email, role, Date.now() + 14 * DAY, Date.now()).run();
  await log(c.env, { account: a.id, actor: c.get("user").email, action: "Invited", detail: `${email} as ${role}` });
  if (!emailReady(c.env)) return c.json({ sent: false });
  await sendEmail(c.env, {
    to: email, subject: `${c.get("user").email} invited you to ${c.env.APP_NAME}`,
    text: `${c.get("user").email} would like your help looking after their business.\n\nSign in with this email address to join: ${new URL(c.req.url).origin}/login\n\nThe invitation works for 14 days.`,
  });
  return c.json({ sent: true });
});

api.delete("/accounts/:account/people/:person", async (c) => {
  const a = await accountFor(c, "owner");
  const person = c.req.param("person");
  if (person === c.get("user").id) throw new UserError("You can't remove yourself. Close the account instead.");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM members WHERE account_id = ? AND user_id = ? AND role <> 'owner'").bind(a.id, person),
    c.env.DB.prepare("DELETE FROM invites WHERE account_id = ? AND id = ?").bind(a.id, person),
  ]);
  await log(c.env, { account: a.id, actor: c.get("user").email, action: "Removed a person", detail: "They can no longer see this account." });
  return c.json({ ok: true });
});

api.post("/accounts/:account/closing", async (c) => {
  const a = await accountFor(c, "owner");
  const close = (await body(c)).close === true;
  await c.env.DB.prepare("UPDATE accounts SET closes_at = ? WHERE id = ?").bind(close ? a.closes_at ?? Date.now() + 30 * DAY : null, a.id).run();
  await log(c.env, { account: a.id, actor: c.get("user").email, action: close ? "Asked to close the account" : "Kept the account", detail: "" });
  return c.json({ ok: true });
});

/** Everything we hold for the account, without saved sign-ins. */
api.get("/accounts/:account/export", async (c) => {
  const a = await accountFor(c, "owner");
  const q = (sql: string) => c.env.DB.prepare(sql).bind(a.id).all().then((r) => r.results);
  const mine = "business_id IN (SELECT id FROM businesses WHERE account_id = ?)";
  const names = ["facts", "drafts", "reviews", "leads", "consent_log", "site_checks", "events", "metrics", "search_terms", "tracked_searches", "search_days", "ai_answers", "competitors"];
  const data: Record<string, unknown> = {
    businesses: await q("SELECT id, name, type, website, timezone, created_at FROM businesses WHERE account_id = ?"),
    contacts: await q(`SELECT business_id, name, email, consent, consent_source, consent_at, last_visit_at FROM contacts WHERE ${mine}`),
    connections: await q(`SELECT business_id, provider, status, label FROM connections WHERE ${mine}`),
    activity: await q("SELECT actor, action, detail, created_at FROM activity WHERE account_id = ?"),
  };
  for (const n of names) data[n] = await q(`SELECT * FROM ${n} WHERE ${mine}`);
  return c.json(data, 200, { "content-disposition": 'attachment; filename="marketingos-data.json"' });
});

// ---- Admin

const admin = new Hono<App>();
admin.use("*", async (c, next) => {
  if (!isAdmin(c.env, c.get("user").email)) throw new UserError("Not found.", 404);
  await next();
});

admin.get("/", async (c) => {
  const db = c.env.DB;
  const since = monthStart();
  const [accounts, byAgent, problems, events, total] = await Promise.all([
    db.prepare(
      `SELECT a.id, a.closes_at, a.created_at, (SELECT u.email FROM members m JOIN users u ON u.id = m.user_id WHERE m.account_id = a.id AND m.role = 'owner' LIMIT 1) AS owner,
         (SELECT MAX(u.last_seen_at) FROM members m JOIN users u ON u.id = m.user_id WHERE m.account_id = a.id) AS seen,
         (SELECT COUNT(*) FROM businesses b WHERE b.account_id = a.id) AS sites,
         (SELECT COUNT(*) FROM drafts d JOIN businesses b ON b.id = d.business_id WHERE b.account_id = a.id AND d.status = 'waiting') AS waiting,
         (SELECT COALESCE(SUM(u.cost_micros), 0) FROM usage u JOIN businesses b ON b.id = u.business_id WHERE b.account_id = a.id AND u.created_at >= ?) AS cost
       FROM accounts a ORDER BY cost DESC, a.created_at DESC LIMIT 200`).bind(since).all(),
    db.prepare("SELECT agent, SUM(cost_micros) AS cost, COUNT(*) AS n FROM usage WHERE created_at >= ? GROUP BY agent ORDER BY cost DESC").bind(since).all(),
    db.prepare(
      `SELECT a.id, a.actor, a.action, a.detail, a.created_at, b.name AS business FROM activity a LEFT JOIN businesses b ON b.id = a.business_id
       WHERE a.problem = 1 AND a.created_at > ? ORDER BY a.created_at DESC LIMIT 20`).bind(Date.now() - 7 * DAY).all(),
    db.prepare("SELECT actor, action, detail, created_at FROM activity WHERE account_id IS NULL ORDER BY created_at DESC LIMIT 20").all(),
    db.prepare("SELECT COALESCE(SUM(cost_micros), 0) AS cost FROM usage WHERE created_at >= ?").bind(since).first<{ cost: number }>(),
  ]);
  return c.json({
    accounts: accounts.results, byAgent: byAgent.results, problems: problems.results, events: events.results, cost: total!.cost,
    limit: Number(await setting(c.env, "monthly_limit_cents")), businessLimit: Number(await setting(c.env, "business_limit_cents")), stopped: (await setting(c.env, "stopped")) === "1",
  });
});

admin.patch("/", async (c) => {
  const b = await body(c);
  const set = async (key: string, value: string, detail: string) => {
    await c.env.DB.prepare("INSERT INTO settings VALUES (?,?) ON CONFLICT DO UPDATE SET value = excluded.value").bind(key, value).run();
    await log(c.env, { actor: c.get("user").email, action: "Changed settings", detail });
  };
  for (const [key, field, label] of [["monthly_limit_cents", "limit", "Monthly limit"], ["business_limit_cents", "businessLimit", "Limit for each business"]] as const)
    if (b[field] !== undefined) {
      const cents = Number(b[field]);
      if (!Number.isInteger(cents) || cents < 0 || cents > 10_000_000) throw new UserError("Enter an amount in dollars.");
      await set(key, String(cents), `${label} is now $${(cents / 100).toFixed(2)}`);
    }
  if (b.stopped !== undefined) await set("stopped", b.stopped ? "1" : "0", b.stopped ? "Stopped every agent" : "Started every agent again");
  return c.json({ ok: true });
});
api.route("/admin", admin);
