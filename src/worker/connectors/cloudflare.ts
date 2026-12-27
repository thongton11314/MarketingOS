import type { Business, Env } from "../env";
import { UserError } from "../env";
import { callJson, jsonBody, service, ServiceError } from "../http";
import { DAY, dayIn } from "../util";
import { saveMetrics } from "./google";
import { live, markSignedOut, saveConnection } from "./store";

type Secret = { token: string };
const api = (env: Env) => `${service(env, "https://api.cloudflare.com")}/client/v4`;

export async function connectCloudflare(env: Env, business: Business, token: string) {
  if (!business.host) throw new UserError("Add this business's website first.");
  const headers = { authorization: `Bearer ${token}` };
  // The site may be www.shop.com while Cloudflare knows it as shop.com.
  const parts = business.host.split(".");
  for (let i = 0; i < Math.max(1, parts.length - 1); i++) {
    const name = parts.slice(i).join(".");
    const r = await callJson<{ result?: { id: string; name: string }[] }>("Cloudflare", `${api(env)}/zones?name=${encodeURIComponent(name)}`, { headers });
    const zone = r.result?.[0];
    if (zone) {
      await saveConnection(env, business.id, "cloudflare", { status: "connected", label: zone.name, meta: { zone: zone.id }, secret: { token } });
      return;
    }
  }
  throw new UserError(`That key works, but it can't see ${business.host}. Give it Zone Read and Analytics Read for this site.`);
}

export async function syncCloudflare(env: Env, business: Business) {
  const c = await live<Secret>(env, business.id, "cloudflare");
  if (!c) return;
  const query = `query ($zone: string, $from: Date, $to: Date) { viewer { zones(filter: { zoneTag: $zone }) {
    httpRequests1dGroups(limit: 60, orderBy: [date_ASC], filter: { date_geq: $from, date_leq: $to }) {
      dimensions { date } sum { requests cachedRequests threats pageViews } uniq { uniques } } } } }`;
  let r: any;
  try {
    r = await callJson("Cloudflare", `${api(env)}/graphql`, jsonBody(
      { query, variables: { zone: c.meta.zone, from: dayIn("UTC", Date.now() - 29 * DAY), to: dayIn("UTC") } },
      { authorization: `Bearer ${c.secret.token}` },
    ));
  } catch (e) {
    if (e instanceof ServiceError && (e.status === 401 || e.status === 403)) {
      await markSignedOut(env, business.id, "cloudflare", "The Cloudflare key stopped working.");
      throw new UserError("The Cloudflare key stopped working. Add a new one under Settings.", 409);
    }
    throw e;
  }
  if (r.errors?.length) throw new ServiceError("Cloudflare", 200, `Cloudflare said: ${r.errors[0].message}`);
  const rows: [string, string, number][] = [];
  for (const g of r.data?.viewer?.zones?.[0]?.httpRequests1dGroups ?? []) {
    const day = g.dimensions.date;
    rows.push(["requests", day, g.sum.requests], ["cached", day, g.sum.cachedRequests], ["threats", day, g.sum.threats],
      ["page_views", day, g.sum.pageViews], ["visitors", day, g.uniq.uniques]);
  }
  await saveMetrics(env, business.id, "cloudflare", rows);
}
