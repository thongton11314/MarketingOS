import type { Context } from "hono";
import type { Env } from "./env";
import { dayIn, hmac, id, rateLimit } from "./util";

/** The script owners add to their website. No cookies, nothing stored in the browser. */
export const TAG_SCRIPT = `(function () {
  var s = document.currentScript, key = s && s.getAttribute("data-key");
  if (!key || navigator.globalPrivacyControl || navigator.webdriver) return;
  var url = new URL("/e", s.src).href, last = "";
  function send(type) {
    var q = new URLSearchParams(location.search);
    var body = JSON.stringify({ k: key, t: type, p: location.pathname, r: document.referrer, s: q.get("utm_source") || "", g: q.has("gclid") ? 1 : 0 });
    if (!(navigator.sendBeacon && navigator.sendBeacon(url, body)))
      fetch(url, { method: "POST", body: body, keepalive: true, mode: "no-cors" }).catch(function () {});
  }
  function view() { if (location.pathname !== last) { last = location.pathname; send("view"); } }
  function kind(a) {
    var h = a.href || "", t = (a.getAttribute("aria-label") || a.textContent || "").toLowerCase();
    if (/^tel:/i.test(h)) return "call";
    if (/^(sms|whatsapp):|\\/\\/(wa\\.me|m\\.me)\\//i.test(h)) return "message";
    if (/^mailto:/i.test(h)) return "email";
    if (/maps\\.(google|apple)\\.|google\\.[a-z.]+\\/maps|goo\\.gl\\/maps|maps\\.app\\.goo\\.gl/i.test(h) || /\\bdirections\\b/.test(t)) return "directions";
    if (/\\b(add to cart|buy now|check ?out)\\b/.test(t)) return "buy";
    if (/\\b(quote|estimate)\\b/.test(t)) return "quote";
    if (/\\b(order|takeout|delivery)\\b/.test(t)) return "order";
    if (/\\b(book|reserve|appointment|schedule)\\b/.test(t) || /booking|appointment/i.test(h)) return "book";
    if (/\\bmenu\\b/.test(t) && a.tagName === "A") return "menu";
    if (/\\/\\/([a-z]+\\.)?(facebook|instagram|tiktok|youtube|yelp)\\.com/i.test(h)) return "social";
    return "";
  }
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest && e.target.closest("a, button"), t = a && kind(a);
    if (t) send(t);
  }, true);
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f && f.querySelector && f.querySelector("textarea, input[type=email], input[type=tel]")) send("form");
  }, true);
  ["pushState", "replaceState"].forEach(function (m) {
    var old = history[m];
    history[m] = function () { var r = old.apply(this, arguments); setTimeout(view, 0); return r; };
  });
  addEventListener("popstate", view);
  view();
})();
`;

const TYPES = new Set(["view", "call", "book", "order", "directions", "quote", "menu", "form", "message", "email", "social", "buy"]);
const BOTS = /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor|curl|wget|python|axios|SiteCheck/i;

export function sourceOf(referrer: string, utm: string, ad: boolean, host: string): string {
  if (ad) return "Google Ads";
  let from = utm.toLowerCase();
  if (!from) {
    try {
      from = new URL(referrer).hostname.toLowerCase();
    } catch {
      return "Direct";
    }
    if (from.replace(/^www\./, "") === host.replace(/^www\./, "")) return "Direct";
  }
  const known: [RegExp, string][] = [
    [/google|^gbp$|^gmb$/, "Google"], [/instagram|^ig$/, "Instagram"], [/facebook|^fb/, "Facebook"], [/bing|duckduckgo|yahoo|ecosia/, "Other search"],
    [/yelp/, "Yelp"], [/tiktok/, "TikTok"], [/chatgpt|openai|perplexity|claude|gemini/, "AI assistants"], [/mail|newsletter/, "Email"], [/nextdoor/, "Nextdoor"],
  ];
  return known.find(([re]) => re.test(from))?.[1] ?? from.replace(/^www\./, "").replace(/[^\w.-]/g, "").slice(0, 60);
}

/** Records one visit or tap. Always answers 204, so a website never sees an error from us. */
export async function recordEvent(c: Context<{ Bindings: Env }>) {
  const done = () => c.body(null, 204, { "access-control-allow-origin": "*" });
  const env = c.env;
  try {
    const text = await c.req.text();
    if (text.length > 4000) return done();
    const e = JSON.parse(text) as { k: string; t: string; p: string; r: string; s: string; g: number };
    const ua = c.req.header("user-agent") ?? "";
    if (!TYPES.has(e.t) || !ua || BOTS.test(ua) || typeof e.k !== "string" || typeof e.p !== "string") return done();
    const b = await env.DB.prepare(
      "SELECT b.id, b.host, b.timezone, b.tag_seen_at FROM businesses b JOIN accounts a ON a.id = b.account_id WHERE tag_key = ? AND a.closes_at IS NULL",
    ).bind(e.k).first<{ id: string; host: string | null; timezone: string; tag_seen_at: number | null }>();
    // The key is public, so visits only count from the business's own website.
    const origin = new URL(c.req.header("origin") ?? "null:").hostname.replace(/^www\./, "");
    if (!b?.host || origin !== b.host.replace(/^www\./, "")) return done();

    const ip = c.req.header("cf-connecting-ip") ?? "local";
    const day = dayIn(b.timezone);
    const visitor = (await hmac(env, `visitor:${day}:${b.id}:${ip}:${ua}`)).slice(0, 24);
    await rateLimit(env, `e:${b.id}:${visitor}`, 200, 3_600_000);
    const known = await env.DB.prepare("SELECT source FROM events WHERE business_id = ? AND day = ? AND visitor = ? ORDER BY created_at LIMIT 1")
      .bind(b.id, day, visitor).first<{ source: string }>();
    const source = known?.source ?? sourceOf(String(e.r ?? ""), String(e.s ?? "").slice(0, 60), e.g === 1, b.host);
    const path = (e.p.split(/[?#]/)[0]!.replace(/(.)\/$/, "$1") || "/").slice(0, 200);
    await env.DB.prepare("INSERT INTO events (id, business_id, day, visitor, type, path, source, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(id(), b.id, day, visitor, e.t, path, source, Date.now()).run();
    if (!b.tag_seen_at) await env.DB.prepare("UPDATE businesses SET tag_seen_at = ? WHERE id = ?").bind(Date.now(), b.id).run();
  } catch (err) {
    if (!(err instanceof SyntaxError)) console.warn("tag", String(err));
  }
  return done();
}
