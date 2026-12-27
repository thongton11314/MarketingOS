import { BUSINESS_TYPES, TAP_LABELS, type TapType } from "../shared/catalog";
import type { Business, Env } from "./env";
import { DAY, dayIn } from "./util";

const TAPS = "type <> 'view'";

export async function websiteNumbers(env: Env, b: Business, days: number) {
  const from = dayIn(b.timezone, Date.now() - (days - 1) * DAY);
  const before = dayIn(b.timezone, Date.now() - (2 * days - 1) * DAY);
  const q = <T>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(b.id, ...args).all<T>().then((r) => r.results);
  const visit = "COUNT(DISTINCT day || visitor)";
  const [totals, previous, taps, sources, pages, byDay] = await Promise.all([
    q<{ visits: number; taps: number }>(`SELECT ${visit} AS visits, COALESCE(SUM(${TAPS}), 0) AS taps FROM events WHERE business_id = ? AND day >= ?`, from),
    q<{ visits: number; taps: number }>(`SELECT ${visit} AS visits, COALESCE(SUM(${TAPS}), 0) AS taps FROM events WHERE business_id = ? AND day >= ? AND day < ?`, before, from),
    q<{ type: TapType; n: number }>(`SELECT type, COUNT(*) AS n FROM events WHERE business_id = ? AND day >= ? AND ${TAPS} GROUP BY type`, from),
    q<{ source: string; visits: number; taps: number }>(`SELECT source, ${visit} AS visits, SUM(${TAPS}) AS taps FROM events WHERE business_id = ? AND day >= ? GROUP BY source ORDER BY visits DESC LIMIT 10`, from),
    q<{ path: string; visits: number; taps: number }>(`SELECT path, ${visit} AS visits, SUM(${TAPS}) AS taps FROM events WHERE business_id = ? AND day >= ? GROUP BY path ORDER BY visits DESC LIMIT 30`, from),
    q<{ day: string; visits: number; taps: number }>(`SELECT day, ${visit} AS visits, SUM(${TAPS}) AS taps FROM events WHERE business_id = ? AND day >= ? GROUP BY day ORDER BY day`, from),
  ]);
  const t = totals[0]!;
  const order = BUSINESS_TYPES[b.type].taps as readonly TapType[];
  const counts = new Map(taps.map((x) => [x.type, x.n]));
  const types = [...order, ...[...counts.keys()].filter((k) => !order.includes(k))];
  return {
    visits: t.visits, taps: t.taps, previous: previous[0]!, byDay, sources,
    tapTypes: types.map((type) => ({ type, label: TAP_LABELS[type] ?? type, n: counts.get(type) ?? 0 })),
    pages: pages.map((p) => ({ ...p, verdict: verdict(p, t.visits ? t.taps / t.visits : 0) })).sort((a, z) => RANK[a.verdict] - RANK[z.verdict] || z.visits - a.visits),
  };
}

export type Verdict = "Improve" | "Do more" | "Keep" | "Too early";
const RANK: Record<Verdict, number> = { Improve: 0, "Do more": 1, Keep: 2, "Too early": 3 };

/** Judges a page against the site's own average, and only once enough people have seen it. */
export function verdict(p: { visits: number; taps: number }, average: number): Verdict {
  if (p.visits < 20) return "Too early";
  const rate = p.taps / p.visits;
  if (p.taps === 0 || rate < average * 0.5) return "Improve";
  return rate > average * 1.3 ? "Do more" : "Keep";
}

/** The weekday with clearly fewest visits over the last four weeks, or null when it's too early to say. */
export async function quietDay(env: Env, b: Business) {
  const { results } = await env.DB.prepare(
    "SELECT CAST(strftime('%w', day) AS INTEGER) AS d, COUNT(DISTINCT day || visitor) AS n FROM events WHERE business_id = ? AND day >= ? GROUP BY d",
  ).bind(b.id, dayIn(b.timezone, Date.now() - 28 * DAY)).all<{ d: number; n: number }>();
  const total = results.reduce((s, r) => s + r.n, 0);
  if (results.length < 7 || total < 140) return null;
  const low = results.sort((x, y) => x.n - y.n)[0]!;
  return low.n < (total / 7) * 0.75 ? ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][low.d]! : null;
}

/** Totals from Google or Cloudflare for the last `days` complete days, and the same length before. */
export async function outsideNumbers(env: Env, b: Business, source: string, days: number) {
  // Google's numbers arrive a few days late, so both periods end at the newest day we have.
  const last = await env.DB.prepare("SELECT MAX(day) AS day FROM metrics WHERE business_id = ? AND source = ? AND value > 0").bind(b.id, source).first<{ day: string | null }>();
  if (!last?.day) return null;
  const end = Date.parse(last.day);
  const day = (back: number) => dayIn("UTC", end - back * DAY);
  const { results } = await env.DB.prepare(
    `SELECT metric, SUM(CASE WHEN day > ?3 THEN value ELSE 0 END) AS now, SUM(CASE WHEN day <= ?3 THEN value ELSE 0 END) AS before, MIN(day) AS first
     FROM metrics WHERE business_id = ?1 AND source = ?2 AND day > ?4 GROUP BY metric`,
  ).bind(b.id, source, day(days), day(2 * days)).all<{ metric: string; now: number; before: number; first: string }>();
  return { until: last.day, metrics: Object.fromEntries(results.map((r) => [r.metric, { now: r.now, before: r.first <= day(days) ? r.before : null }])) };
}
