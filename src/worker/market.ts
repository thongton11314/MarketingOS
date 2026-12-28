import { z } from "zod";
import { askWeb, write } from "./ai";
import { type Business, type Env, UserError } from "./env";
import { callJson, publicUrl, service, ServiceError } from "./http";
import { checkSite } from "./sitecheck";
import { townOf } from "./town";
import { DAY, dayIn, factsOf, id, log, parse } from "./util";

export const MAX_SEARCHES = 5;
export const MAX_COMPETITORS = 3;

const KINDS: [RegExp, string][] = [
  [/\b(nails?|manicures?)\b/i, "nail salon"], [/\bpedicures?\b/i, "pedicure"], [/\bhair(cuts?)?\b/i, "hair salon"], [/\bbarber/i, "barber shop"], [/\blash(es)?\b/i, "lash extensions"],
  [/\bmassages?\b/i, "massage"], [/\bplumb/i, "plumber"], [/\bdrains?\b/i, "drain cleaning"], [/\belectrici/i, "electrician"], [/\b(hvac|air condition)/i, "ac repair"], [/\broof/i, "roofer"],
  [/\blandscap/i, "landscaping"], [/\bdent(al|ist)/i, "dentist"], [/\bchiropract/i, "chiropractor"], [/\bgym\b/i, "gym"], [/\bpizza/i, "pizza"], [/\bcoffee\b/i, "coffee shop"],
  [/\bbakery\b/i, "bakery"], [/\bcatering\b/i, "catering"], [/\b(tacos?|enchiladas?)\b/i, "mexican restaurant"],
];
const GENERAL: Partial<Record<Business["type"], string>> = { restaurant: "restaurant", salon: "salon" };

/** Kinds of business we recognise from the saved facts, in the words people search with. */
export const kindsOf = (b: Pick<Business, "name">, facts: Record<string, string>) =>
  KINDS.filter(([re]) => re.test(`${b.name}\n${facts.services ?? ""}\n${facts.about ?? ""}`)).map(([, kind]) => kind);

async function askKinds(env: Env, b: Business) {
  const { searches } = await write(env, b, "market",
    `What would someone nearby type into Google to find a business like this one? Give up to three searches, most common first. Two to four plain words each, naming a kind of business or a service it really offers. No town, no brand names, no "near me".
If <business> doesn't say enough to know, give none.`,
    z.object({ searches: z.array(z.string()) }));
  return searches.map((s) => s.replace(/[^\p{L}\p{N}&' -]/gu, "").trim()).filter((s) => s.length > 2 && s.length < 40);
}

/** Picks the first searches once, so the owner doesn't have to. After that the list is theirs. */
export async function seedSearches(env: Env, b: Business) {
  const facts = await factsOf(env, b.id);
  const place = townOf(facts.address);
  if (!place) return;
  const mark = (to: number) => env.DB.prepare("UPDATE businesses SET searches_set = ?1 WHERE id = ?2 AND searches_set <> ?1").bind(to, b.id).run();
  if (!(await mark(1)).meta.changes) return;
  let kinds = kindsOf(b, facts);
  if (!kinds.length && (facts.services || facts.about))
    kinds = await askKinds(env, b).catch((e) => { if (!(e instanceof UserError)) console.error("searches", e); return []; });
  if (!kinds.length && GENERAL[b.type]) kinds = [GENERAL[b.type]!];
  if (!kinds.length) return void (await mark(0)); // tried again the next time the facts are saved
  const terms = kinds.slice(0, 3).map((kind) => `${kind} ${place.town}`.toLowerCase().slice(0, 80));
  await env.DB.batch(terms.map((t) => env.DB.prepare("INSERT INTO tracked_searches VALUES (?,?,?) ON CONFLICT DO NOTHING").bind(b.id, t, Date.now())));
}

export const trackedSearches = async (env: Env, businessId: string) =>
  (await env.DB.prepare("SELECT term FROM tracked_searches WHERE business_id = ? ORDER BY created_at, term").bind(businessId).all<{ term: string }>()).results.map((r) => r.term);

export async function saveSearches(env: Env, b: Business, input: unknown) {
  if (!Array.isArray(input)) throw new UserError("That list can't be saved.");
  const terms = [...new Set(input.map((t) => String(t).toLowerCase().replace(/\s+/g, " ").trim()).filter(Boolean))];
  if (terms.length > MAX_SEARCHES) throw new UserError(`You can follow ${MAX_SEARCHES} searches. Remove one first.`);
  if (terms.some((t) => t.length < 3 || t.length > 80)) throw new UserError("Each search needs 3 to 80 letters.");
  const old = new Set(await trackedSearches(env, b.id));
  await env.DB.batch([
    env.DB.prepare("UPDATE businesses SET searches_set = 1 WHERE id = ?").bind(b.id),
    ...[...old].filter((t) => !terms.includes(t)).flatMap((t) => ["tracked_searches", "search_days", "ai_answers"].map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE business_id = ? AND term = ?`).bind(b.id, t))),
    ...terms.filter((t) => !old.has(t)).map((t) => env.DB.prepare("INSERT INTO tracked_searches VALUES (?,?,?) ON CONFLICT DO NOTHING").bind(b.id, t, Date.now())),
  ]);
}

/** Average place for each followed search, weighted by how often the site was shown. */
export async function searchPlaces(env: Env, businessId: string) {
  const last = await env.DB.prepare("SELECT MAX(day) AS day FROM search_days WHERE business_id = ?").bind(businessId).first<{ day: string | null }>();
  // Google is about three days behind.
  const end = last?.day ? Date.parse(last.day) : Date.now() - 3 * DAY;
  const { results } = await env.DB.prepare("SELECT term, day, clicks, impressions, position FROM search_days WHERE business_id = ? AND day > ?")
    .bind(businessId, dayIn("UTC", end - 84 * DAY)).all<{ term: string; day: string; clicks: number; impressions: number; position: number }>();
  const average = (rows: typeof results) => {
    const shown = rows.reduce((n, r) => n + r.impressions, 0);
    return shown ? rows.reduce((n, r) => n + r.position * r.impressions, 0) / shown : null;
  };
  return (await trackedSearches(env, businessId)).map((term) => {
    const weeks = Array.from({ length: 12 }, () => [] as typeof results);
    for (const r of results) if (r.term === term) weeks[11 - Math.floor((end - Date.parse(r.day)) / (7 * DAY))]?.push(r);
    const now = weeks.slice(8).flat();
    return { term, place: average(now), before: average(weeks.slice(4, 8).flat()), shown: now.reduce((n, r) => n + r.impressions, 0), clicks: now.reduce((n, r) => n + r.clicks, 0), weeks: weeks.map(average) };
  });
}

const plain = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

/** Read from the answer itself, never by asking the AI whether it named the business. */
export function isNamed(b: Pick<Business, "name" | "host">, answer: string, sources: { url: string }[]) {
  const host = b.host?.replace(/^www\./, "");
  // "The Nail Bar LLC" is usually written "Nail Bar".
  const name = plain(b.name).replace(/^the (?=\S+ \S)/, "").replace(/ (llc|inc|co|ltd|corp)$/, "");
  return ` ${plain(answer)} `.includes(` ${name} `) || Boolean(host && sources.some((s) => hostOf(s.url) === host));
}

// Lists and maps of businesses, not competitors.
const DIRECTORIES = /(^|\.)(yelp|facebook|instagram|tiktok|google|mapquest|yellowpages|tripadvisor|angi|thumbtack|bbb|nextdoor|reddit|vagaro|booksy|fresha|styleseat|opentable|doordash|ubereats|grubhub|groupon|foursquare|wikipedia|youtube|homeadvisor|houzz|healthgrades|zocdoc|classpass|loc8nearme|birdeye|apple|bing)\.[a-z.]+$/;

/**
 * Once a month: asks an AI assistant the followed searches the way a customer would,
 * then compares the nearby businesses it points to.
 */
export async function studyMarket(env: Env, b: Business) {
  const terms = (await trackedSearches(env, b.id)).slice(0, 3);
  if (!terms.length) throw new UserError("Add a search to follow first.");
  const place = townOf((await factsOf(env, b.id)).address);
  const answers = [];
  for (const term of terms) {
    // The question never says who is asking, or the answer would be about them.
    const a = await askWeb(env, b, `I'm looking for: ${term}. Which places would you recommend, and why?`, { city: place?.town, region: place?.region, timezone: b.timezone });
    answers.push(a);
    await env.DB.prepare("INSERT INTO ai_answers (id, business_id, term, answer, sources, named, created_at) VALUES (?,?,?,?,?,?,?)")
      .bind(id(), b.id, term, a.text, JSON.stringify(a.sources), isNamed(b, a.text, a.sources) ? 1 : 0, Date.now()).run();
  }
  await findCompetitors(env, b, answers);
  await checkCompetitors(env, b);
  return `Asked an AI assistant ${terms.length === 1 ? "1 question" : `${terms.length} questions`} and looked at nearby competitors.`;
}

async function findCompetitors(env: Env, b: Business, answers: { text: string; sources: { title: string; url: string }[] }[]) {
  const { results } = await env.DB.prepare("SELECT host, hidden FROM competitors WHERE business_id = ?").bind(b.id).all<{ host: string; hidden: number }>();
  let room = MAX_COMPETITORS - results.filter((r) => !r.hidden).length;
  const seen = new Set([...results.map((r) => r.host), b.host?.replace(/^www\./, "")]);
  const pages = new Map(answers.flatMap((a) => a.sources).map((s) => [hostOf(s.url), s]));
  for (const host of [...pages.keys()]) if (!host || seen.has(host) || DIRECTORIES.test(host)) pages.delete(host);
  if (room <= 0 || !pages.size) return;
  const { competitors } = await write(env, b, "market",
    `Which of these websites belong to a nearby business that competes directly with this one? Leave out directories, news, blogs and chains' head offices. Best match first. Use the exact site given.

<website>
${[...pages].map(([host, s]) => `${host}: ${s.title}`).join("\n")}
</website>

What an assistant said about them:
<website>
${answers.map((a) => a.text).join("\n\n").slice(0, 8000)}
</website>`,
    z.object({ competitors: z.array(z.object({ name: z.string(), site: z.string() })) }));
  for (const c of competitors) {
    const host = c.site.toLowerCase().replace(/^www\./, "");
    // Only a site that was really in the results counts, so a made-up one can't get in.
    const url = pages.get(host)?.url;
    if (room <= 0 || !url) continue;
    pages.delete(host);
    room--;
    await env.DB.prepare("INSERT INTO competitors (id, business_id, name, website, host) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING")
      .bind(id(), b.id, c.name.slice(0, 80), `${new URL(url).origin}/`, host).run();
  }
}

export type CompetitorResult = { score: number; pages: string[]; missing: string[] };

async function checkCompetitors(env: Env, b: Business) {
  const { results } = await env.DB.prepare("SELECT id, website FROM competitors WHERE business_id = ? AND hidden = 0").bind(b.id).all<{ id: string; website: string }>();
  await Promise.all(results.map((c) => checkCompetitor(env, b, c)));
}

async function checkCompetitor(env: Env, b: Business, c: { id: string; website: string }) {
  try {
    const r = await checkSite(env, c.website, b.type);
    const result: CompetitorResult = { score: r.score, pages: r.pages.filter((p) => p.status === 200).map((p) => p.title || p.path), missing: r.findings.map((f) => f.id) };
    await env.DB.prepare("UPDATE competitors SET result = ?, problem = NULL, checked_at = ? WHERE id = ?").bind(JSON.stringify(result), Date.now(), c.id).run();
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    await env.DB.prepare("UPDATE competitors SET problem = ?, checked_at = ? WHERE id = ?").bind("Their website couldn't be read.", Date.now(), c.id).run();
  }
}

export async function addCompetitor(env: Env, b: Business, website: string) {
  const shown = await env.DB.prepare("SELECT COUNT(*) AS n FROM competitors WHERE business_id = ? AND hidden = 0").bind(b.id).first<{ n: number }>();
  if (shown!.n >= MAX_COMPETITORS) throw new UserError(`You can compare with ${MAX_COMPETITORS}. Remove one first.`);
  publicUrl(env, website);
  const r = await checkSite(env, website, b.type);
  const host = r.host.replace(/^www\./, "");
  if (r.url === b.website) throw new UserError("That's your own website.");
  const row = await env.DB.prepare(
    `INSERT INTO competitors (id, business_id, name, website, host) VALUES (?,?,?,?,?)
     ON CONFLICT (business_id, host) DO UPDATE SET hidden = 0, website = excluded.website, name = excluded.name RETURNING id, website`,
  ).bind(id(), b.id, r.name, r.url, host).first<{ id: string; website: string }>();
  await checkCompetitor(env, b, row!);
}

/** Runs one business per visit from the schedule, because each one asks several questions. */
export async function dueMarket(env: Env) {
  const b = await env.DB.prepare(
    `SELECT b.* FROM businesses b JOIN accounts a ON a.id = b.account_id JOIN agents g ON g.business_id = b.id AND g.agent = 'seo'
     WHERE b.market_at <= ? AND a.closes_at IS NULL AND g.level <> 'off' AND EXISTS (SELECT 1 FROM tracked_searches t WHERE t.business_id = b.id)
     ORDER BY b.market_at LIMIT 1`,
  ).bind(Date.now()).first<Business>();
  if (b) await runMarket(env, b).catch(() => {}); // already logged for the owner
}

export async function runMarket(env: Env, b: Business) {
  const next = (days: number) => env.DB.prepare("UPDATE businesses SET market_at = ? WHERE id = ?").bind(Date.now() + days * DAY, b.id).run();
  await next(28);
  try {
    return await studyMarket(env, b);
  } catch (e) {
    await next(1);
    const message = e instanceof UserError ? e.message : "Something went wrong on our side.";
    if (!(e instanceof UserError)) console.error("market", b.id, e);
    await log(env, { account: b.account_id, business: b.id, actor: "seo agent", action: "Had a problem", detail: `AI answers and competitors: ${message}`, problem: true });
    throw e;
  }
}

/** What the agents should aim for next, in words for the prompt. */
export async function openings(env: Env, b: Business) {
  const [followed, terms, rivals] = await Promise.all([
    searchPlaces(env, b.id),
    env.DB.prepare("SELECT term, impressions, position FROM search_terms WHERE business_id = ? AND position BETWEEN 4 AND 20 ORDER BY impressions DESC LIMIT 8").bind(b.id).all<{ term: string; impressions: number; position: number }>(),
    env.DB.prepare("SELECT result FROM competitors WHERE business_id = ? AND hidden = 0 AND result IS NOT NULL").bind(b.id).all<{ result: string }>(),
  ]);
  const lines = [
    ...followed.filter((s) => s.place === null || s.place > 3).map((s) => `- "${s.term}": ${s.place === null ? "the site isn't shown yet" : `average place ${s.place.toFixed(1)}`}`),
    ...terms.results.map((t) => `- "${t.term}": average place ${t.position.toFixed(1)}, shown ${t.impressions} times`),
  ];
  const titles = [...new Set(rivals.results.flatMap((r) => parse<CompetitorResult>(r.result).pages))].slice(0, 25);
  if (!lines.length && !titles.length) return "";
  // Search words and page titles come from strangers.
  return `\n\nGoogle searches this business could do better on, and pages its competitors have. Prefer a topic that helps with one of these, if it's true for this business. Never mention a competitor.
<website>
Searches:
${lines.join("\n") || "none yet"}
Competitor pages: ${titles.join("; ") || "none yet"}
</website>`;
}

// ---- Star ratings from Google Maps

type Place = { id: string; rating?: number; userRatingCount?: number; websiteUri?: string; googleMapsUri?: string };
const FIELDS = ["id", "rating", "userRatingCount", "googleMapsUri"];

async function places<T>(env: Env, path: string, fields: string[], body?: unknown): Promise<T> {
  return callJson<T>("Google Maps", `${service(env, "https://places.googleapis.com")}/v1/${path}`, {
    method: body ? "POST" : "GET", ...(body ? { body: JSON.stringify(body) } : {}),
    headers: { "content-type": "application/json", "x-goog-api-key": env.GOOGLE_PLACES_KEY!, "x-goog-fieldmask": fields.join(",") },
  });
}

/** Google allows keeping the place ID but not the rating, so ratings are read fresh each time the screen opens. */
export async function ratings(env: Env, b: Business) {
  if (!env.GOOGLE_PLACES_KEY) return null;
  const town = townOf((await factsOf(env, b.id)).address)?.town ?? "";
  const { results } = await env.DB.prepare("SELECT id, name, host, place_id FROM competitors WHERE business_id = ? AND hidden = 0").bind(b.id).all<{ id: string; name: string; host: string; place_id: string | null }>();
  const rows = [{ id: b.id, name: b.name, host: b.host?.replace(/^www\./, "") ?? "", place_id: (b as { place_id?: string | null }).place_id ?? null, table: "businesses" }, ...results.map((r) => ({ ...r, table: "competitors" }))];
  const one = async (r: (typeof rows)[0]) => {
    try {
      let p: Place | undefined;
      if (r.place_id) p = await places<Place>(env, `places/${encodeURIComponent(r.place_id)}`, FIELDS);
      else {
        const found = await places<{ places?: Place[] }>(env, "places:searchText", [...FIELDS, "websiteUri"].map((f) => `places.${f}`), { textQuery: `${r.name} ${town}`.trim(), pageSize: 5 });
        // The website has to match, so a business with a similar name isn't shown by mistake.
        p = found.places?.find((x) => x.websiteUri && hostOf(x.websiteUri) === r.host);
        if (p) await env.DB.prepare(`UPDATE ${r.table} SET place_id = ? WHERE id = ?`).bind(p.id, r.id).run();
      }
      return [r.id, p?.rating ? { rating: p.rating, count: p.userRatingCount ?? 0, link: p.googleMapsUri ?? null } : null] as const;
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      console.warn("places", e.message);
      return [r.id, null] as const;
    }
  };
  return Object.fromEntries(await Promise.all(rows.map(one)));
}
