export { escapeHtml } from "../shared/page";
import { type Env, UserError } from "./env";

export const DAY = 86_400_000;
export const id = () => crypto.randomUUID();

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export function randomToken(bytes = 32) {
  return b64(crypto.getRandomValues(new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomCode() {
  // 4,294,000,000 is a multiple of 1,000,000, so every code is equally likely.
  const n = new Uint32Array(1);
  do crypto.getRandomValues(n);
  while (n[0]! >= 4_294_000_000);
  return String(n[0]! % 1_000_000).padStart(6, "0");
}

export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

function secret(env: Env) {
  if (!env.APP_SECRET || env.APP_SECRET.length < 32)
    throw new UserError("The app isn't set up yet: APP_SECRET is missing or shorter than 32 characters.", 503);
  return env.APP_SECRET;
}

export async function hmac(env: Env, message: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret(env)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

async function aesKey(env: Env) {
  const base = await crypto.subtle.importKey("raw", enc.encode(secret(env)), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode("connections") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** `context` ties the result to one row, so it can't be copied to another. */
export async function seal(env: Env, context: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(context) },
    await aesKey(env),
    enc.encode(JSON.stringify(value)),
  );
  return `${b64(iv)}.${b64(new Uint8Array(data))}`;
}

export async function unseal<T>(env: Env, context: string, sealed: string): Promise<T> {
  const [iv, data] = sealed.split(".");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(iv!), additionalData: enc.encode(context) },
    await aesKey(env),
    unb64(data!),
  );
  return JSON.parse(dec.decode(plain)) as T;
}

export function dayIn(timezone: string, time = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(time);
}
export const hourIn = (timezone: string, time = Date.now()) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", hourCycle: "h23" }).format(time));

export function validTimezone(tz: unknown) {
  try {
    if (typeof tz === "string" && tz) {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    }
  } catch {}
  return "America/Chicago";
}

export const monthStart = () => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

/** Counts this call and refuses once `max` is passed in the window. */
export async function rateLimit(env: Env, key: string, max: number, windowMs: number) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, expires_at) VALUES (?1, 1, ?2)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN expires_at < ?3 THEN 1 ELSE count + 1 END,
       expires_at = CASE WHEN expires_at < ?3 THEN ?2 ELSE expires_at END
     RETURNING count`,
  ).bind(key, now + windowMs, now).first<{ count: number }>();
  if (row!.count > max) throw new UserError("Too many tries. Wait a little and try again.", 429);
}

export async function log(
  env: Env,
  e: { account?: string | null; business?: string | null; actor: string; action: string; detail: string; problem?: boolean },
) {
  await env.DB.prepare(
    "INSERT INTO activity (id, account_id, business_id, actor, action, detail, problem, created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).bind(id(), e.account ?? null, e.business ?? null, e.actor, e.action, e.detail.slice(0, 500), e.problem ? 1 : 0, Date.now()).run();
}

export const parse = <T>(json: string) => JSON.parse(json) as T;

export async function factsOf(env: Env, businessId: string) {
  const { results } = await env.DB.prepare("SELECT key, value FROM facts WHERE business_id = ?").bind(businessId)
    .all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value])) as Record<string, string>;
}

export async function setting(env: Env, key: string) {
  return (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? "";
}
