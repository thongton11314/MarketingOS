import type { Business, Env } from "../env";
import { UserError } from "../env";
import { callJson, jsonBody, service, ServiceError } from "../http";
import { DAY, dayIn } from "../util";
import { type Connection, live, markSignedOut, saveConnection } from "./store";

// Business Profile access needs Google's approval of the app:
// https://developers.google.com/my-business/content/prereqs
export const LOGIN_SCOPES = "openid email profile";
export const CONNECT_SCOPES =
  "openid email https://www.googleapis.com/auth/business.manage https://www.googleapis.com/auth/webmasters.readonly";

type Secret = { refresh: string; access: string; expires: number };
type Location = { account: string; location: string; title: string; place: string };
type Tokens = { access_token: string; expires_in: number; refresh_token?: string; id_token?: string; scope?: string };

export const googleReady = (env: Env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

export function googleAuthUrl(env: Env, redirect: string, state: string, connect: boolean) {
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!, redirect_uri: redirect, response_type: "code", state,
    scope: connect ? CONNECT_SCOPES : LOGIN_SCOPES,
    ...(connect ? { access_type: "offline", prompt: "consent select_account" } : { prompt: "select_account" }),
  });
  return `${service(env, "https://accounts.google.com")}/o/oauth2/v2/auth?${q}`;
}

export const googleTokens = (env: Env, grant: Record<string, string>) =>
  callJson<Tokens>("Google", `${service(env, "https://oauth2.googleapis.com")}/token`, {
    method: "POST",
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, ...grant }),
  });

/** The token comes straight from Google over https, so its signature doesn't need checking again. */
export function readIdToken(env: Env, token: string): { email: string; name?: string } {
  const part = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
  if (claims.aud !== env.GOOGLE_CLIENT_ID || !claims.email || claims.email_verified !== true)
    throw new UserError("Google didn't confirm that email address. Sign in with a code instead.", 401);
  return { email: String(claims.email).toLowerCase(), name: claims.name };
}

const api = {
  accounts: "https://mybusinessaccountmanagement.googleapis.com",
  info: "https://mybusinessbusinessinformation.googleapis.com",
  v4: "https://mybusiness.googleapis.com",
  performance: "https://businessprofileperformance.googleapis.com",
  search: "https://www.googleapis.com",
};

/** Calls Google as the owner. A sign-in that no longer works is marked, so the owner sees a button to fix it. */
async function google<T>(env: Env, c: Connection<Secret>, base: string, path: string, init: RequestInit = {}): Promise<T> {
  if (c.secret.expires < Date.now() + 60_000) {
    try {
      const t = await googleTokens(env, { grant_type: "refresh_token", refresh_token: c.secret.refresh });
      c.secret = { refresh: t.refresh_token ?? c.secret.refresh, access: t.access_token, expires: Date.now() + t.expires_in * 1000 };
      await saveConnection(env, c.business_id, "google", c);
    } catch (e) {
      if (e instanceof ServiceError && (e.status === 400 || e.status === 401)) await signedOut(env, c);
      throw e;
    }
  }
  try {
    return await callJson<T>("Google", service(env, base) + path, {
      ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${c.secret.access}` },
    });
  } catch (e) {
    if (e instanceof ServiceError && e.status === 401) await signedOut(env, c);
    throw e;
  }
}

async function signedOut(env: Env, c: Connection<Secret>): Promise<never> {
  await markSignedOut(env, c.business_id, "google", "Google signed you out.");
  throw new UserError("Google signed you out. Connect it again under Settings.", 409);
}

export async function finishGoogleConnect(env: Env, business: Business, tokens: Tokens) {
  if (!tokens.refresh_token || !tokens.scope?.includes("business.manage"))
    throw new UserError("Google didn't give full access. Connect again and tick every box.");
  const secret: Secret = { refresh: tokens.refresh_token, access: tokens.access_token, expires: Date.now() + tokens.expires_in * 1000 };
  const c = { business_id: business.id, status: "choose", label: "", meta: {}, secret } as Connection<Secret>;
  const { accounts = [] } = await google<{ accounts?: { name: string }[] }>(env, c, api.accounts, "/v1/accounts");
  const locations: Location[] = [];
  for (const a of accounts.slice(0, 10)) {
    const r = await google<{ locations?: any[] }>(env, c, api.info, `/v1/${a.name}/locations?pageSize=100&readMask=name,title,storefrontAddress,websiteUri`);
    for (const l of r.locations ?? [])
      locations.push({ account: a.name, location: l.name, title: l.title, place: [l.storefrontAddress?.locality, l.storefrontAddress?.administrativeArea].filter(Boolean).join(", ") });
  }
  if (!locations.length) throw new UserError("This Google sign-in doesn't manage any business profiles. Try the one you use for your profile.");
  await saveConnection(env, business.id, "google", { status: "choose", label: "", meta: { locations }, secret });
}

export async function chooseLocation(env: Env, c: Connection<Secret>, location: string) {
  const picked = (c.meta.locations as Location[] | undefined)?.find((l) => l.location === location);
  if (!picked) throw new UserError("Choose one of the listed profiles.");
  await saveConnection(env, c.business_id, "google", { status: "connected", label: picked.title, meta: { ...picked }, secret: c.secret });
}

const STARS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

export async function syncReviews(env: Env, business: Business) {
  const c = await live<Secret>(env, business.id, "google");
  if (!c) return 0;
  const { reviews = [] } = await google<{ reviews?: any[] }>(env, c, api.v4, `/v4/${c.meta.account}/${c.meta.location}/reviews?pageSize=50`);
  if (!reviews.length) return 0;
  await env.DB.batch(reviews.map((r) =>
    env.DB.prepare(
      `INSERT INTO reviews (id, business_id, source, external_id, author, rating, text, reply, reviewed_at) VALUES (?,?,'google',?,?,?,?,?,?)
       ON CONFLICT (business_id, source, external_id) DO UPDATE SET rating = excluded.rating, text = excluded.text, reply = excluded.reply`,
    ).bind(crypto.randomUUID(), business.id, r.reviewId, r.reviewer?.displayName ?? "A customer", STARS[r.starRating] ?? 0,
      (r.comment ?? "").slice(0, 4000), r.reviewReply?.comment ?? null, Date.parse(r.createTime) || Date.now())));
  return reviews.length;
}

const METRICS = ["CALL_CLICKS", "WEBSITE_CLICKS", "BUSINESS_DIRECTION_REQUESTS"];

export async function syncGoogleNumbers(env: Env, business: Business) {
  const c = await live<Secret>(env, business.id, "google");
  if (!c) return;
  const start = new Date(Date.now() - 60 * DAY);
  const end = new Date();
  const q = new URLSearchParams(METRICS.map((m) => ["dailyMetrics", m]));
  for (const [k, d] of [["start_date", start], ["end_date", end]] as const) {
    q.set(`dailyRange.${k}.year`, String(d.getUTCFullYear()));
    q.set(`dailyRange.${k}.month`, String(d.getUTCMonth() + 1));
    q.set(`dailyRange.${k}.day`, String(d.getUTCDate()));
  }
  const r = await google<any>(env, c, api.performance, `/v1/${c.meta.location}:fetchMultiDailyMetricsTimeSeries?${q}`);
  const rows: [string, string, number][] = [];
  for (const group of r.multiDailyMetricTimeSeries ?? [])
    for (const s of group.dailyMetricTimeSeries ?? [])
      for (const v of s.timeSeries?.datedValues ?? [])
        rows.push([s.dailyMetric, `${v.date.year}-${String(v.date.month).padStart(2, "0")}-${String(v.date.day).padStart(2, "0")}`, Number(v.value ?? 0)]);
  await saveMetrics(env, business.id, "google", rows);
}

export async function saveMetrics(env: Env, businessId: string, source: string, rows: [string, string, number][]) {
  for (let i = 0; i < rows.length; i += 50)
    await env.DB.batch(rows.slice(i, i + 50).map(([m, d, v]) =>
      env.DB.prepare(
        "INSERT INTO metrics (business_id, source, metric, day, value) VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET value = excluded.value",
      ).bind(businessId, source, m, d, v)));
}

/** The owner's Search Console property for this website, if they have one. */
async function searchSite(env: Env, c: Connection<Secret>, business: Business) {
  if (!business.host) return;
  const { siteEntry = [] } = await google<{ siteEntry?: { siteUrl: string }[] }>(env, c, api.search, "/webmasters/v3/sites");
  const host = business.host.replace(/^www\./, "");
  return siteEntry.map((s) => s.siteUrl).find((u) => u === `sc-domain:${host}` || u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") === host);
}

/** Searches that showed the site, from Search Console. Skipped when the site isn't in the owner's Search Console. */
export async function syncSearches(env: Env, business: Business) {
  const c = await live<Secret>(env, business.id, "google");
  const site = c && (await searchSite(env, c, business));
  if (!c || !site) return;
  const query = (from: number, to: number) =>
    google<{ rows?: any[] }>(env, c, api.search, `/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, jsonBody({
      startDate: dayIn("UTC", Date.now() - from * DAY), endDate: dayIn("UTC", Date.now() - to * DAY), dimensions: ["query"], rowLimit: 50,
    }));
  const [now, before] = await Promise.all([query(30, 3), query(58, 31)]);
  const old = new Map((before.rows ?? []).map((r) => [r.keys[0], r.position]));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM search_terms WHERE business_id = ?").bind(business.id),
    ...(now.rows ?? []).map((r) => env.DB.prepare("INSERT INTO search_terms VALUES (?,?,?,?,?,?)")
      .bind(business.id, String(r.keys[0]).slice(0, 200), r.clicks, r.impressions, r.position, old.get(r.keys[0]) ?? null)),
  ]);
}

/** Daily numbers for the searches the owner follows, and views in Google's AI answers. */
export async function syncFollowed(env: Env, business: Business) {
  const c = await live<Secret>(env, business.id, "google");
  const site = c && (await searchSite(env, c, business));
  if (!c || !site) return;
  const path = `/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`;
  const range = { startDate: dayIn("UTC", Date.now() - 87 * DAY), endDate: dayIn("UTC", Date.now() - 2 * DAY), dimensions: ["date"] };
  const { results } = await env.DB.prepare("SELECT term FROM tracked_searches WHERE business_id = ?").bind(business.id).all<{ term: string }>();
  for (const { term } of results) {
    // Every word has to be there, so "best nail salon springfield il" counts for "nail salon springfield".
    const filters = term.split(" ").map((expression) => ({ dimension: "query", operator: "contains", expression }));
    const { rows = [] } = await google<{ rows?: any[] }>(env, c, api.search, path, jsonBody({ ...range, dimensionFilterGroups: [{ groupType: "and", filters }] }));
    for (let i = 0; i < rows.length; i += 50)
      await env.DB.batch(rows.slice(i, i + 50).map((r) => env.DB.prepare(
        "INSERT INTO search_days VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position",
      ).bind(business.id, term, r.keys[0], r.clicks, r.impressions, r.position)));
  }
  const ai = await google<{ rows?: any[] }>(env, c, api.search, path, jsonBody({ ...range, type: "web", scope: "generativeAi" }));
  await saveMetrics(env, business.id, "google_ai", (ai.rows ?? []).flatMap((r) => [["shown", r.keys[0], r.impressions ?? 0], ["clicks", r.keys[0], r.clicks ?? 0]] as [string, string, number][]));
}

export async function replyToReview(env: Env, businessId: string, reviewId: string, comment: string | null) {
  const c = await live<Secret>(env, businessId, "google");
  if (!c) throw new UserError("Google isn't connected.", 409);
  const path = `/v4/${c.meta.account}/${c.meta.location}/reviews/${encodeURIComponent(reviewId)}/reply`;
  await google(env, c, api.v4, path, comment === null
    ? { method: "DELETE" }
    : { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ comment }) });
}

export async function createGooglePost(env: Env, businessId: string, summary: string, image?: string, link?: string) {
  const c = await live<Secret>(env, businessId, "google");
  if (!c) throw new UserError("Google isn't connected.", 409);
  const r = await google<{ name: string }>(env, c, api.v4, `/v4/${c.meta.account}/${c.meta.location}/localPosts`, jsonBody({
    languageCode: "en-US", topicType: "STANDARD", summary: summary.slice(0, 1500),
    ...(link ? { callToAction: { actionType: "LEARN_MORE", url: link } } : {}),
    ...(image ? { media: [{ mediaFormat: "PHOTO", sourceUrl: image }] } : {}),
  }));
  return r.name;
}

export async function deleteGooglePost(env: Env, businessId: string, name: string) {
  const c = await live<Secret>(env, businessId, "google");
  if (!c) throw new UserError("Google isn't connected, so the post can't be taken down from here.", 409);
  await google(env, c, api.v4, `/v4/${name}`, { method: "DELETE" });
}
