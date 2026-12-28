import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Role } from "../shared/catalog";
import { emailReady, sendEmail, validEmail } from "./email";
import { type Business, type Draft, type Env, UserError } from "./env";
import { DAY, hmac, id, randomCode, randomToken, rateLimit, sha256 } from "./util";

export type User = { id: string; email: string; name: string | null; checkin: number };
export type App = { Bindings: Env; Variables: { user: User } };
type C = Context<App, any, any>;

const COOKIE = "mos_session";
const secure = (c: C) => new URL(c.req.url).protocol === "https:";
const ip = (c: C) => c.req.header("cf-connecting-ip") ?? "local";

export const isAdmin = (env: Env, email: string) =>
  (env.ADMIN_EMAILS ?? "").toLowerCase().split(",").map((e) => e.trim()).filter(Boolean).includes(email);

export const isPrivate = (env: Env) => env.PRIVATE_PASSCODE !== undefined;

async function checkPasscode(c: C, input: unknown) {
  const env = c.env;
  if (env.PRIVATE_PASSCODE!.trim().length < 16) throw new UserError("The passcode for this private test is too short. It needs 16 characters or more.", 503);
  await rateLimit(env, `passcode:${ip(c)}`, 10, 3_600_000);
  await rateLimit(env, "passcode", 100, 3_600_000);
  // Comparing fingerprints takes the same time whichever letter is wrong.
  const [typed, real] = await Promise.all([hmac(env, `passcode:${String(input ?? "").trim()}`), hmac(env, `passcode:${env.PRIVATE_PASSCODE!.trim()}`)]);
  return typed === real;
}

export async function sendCode(c: C, input: unknown) {
  const email = validEmail(input);
  const env = c.env;
  if (isPrivate(env)) return { email };
  if (env.DEV_MODE !== "1" && !emailReady(env)) throw new UserError("Email isn't set up yet, so we can't send a code.", 503);
  await rateLimit(env, `code:${email}`, 5, 3_600_000);
  await rateLimit(env, `code-ip:${ip(c)}`, 20, 3_600_000);
  const code = randomCode();
  const codeId = id();
  await env.DB.prepare("INSERT INTO login_codes (id, email, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)")
    .bind(codeId, email, await hmac(env, `code:${codeId}:${code}`), Date.now() + 600_000, Date.now()).run();
  if (env.DEV_MODE === "1") return { email, devCode: code };
  await sendEmail(env, {
    to: email, subject: `${code} is your ${env.APP_NAME} code`,
    text: `Your sign-in code is ${code}. It works for 10 minutes.\n\nIf you didn't ask for it, you can ignore this email.`,
  });
  return { email };
}

export async function checkCode(c: C, emailInput: unknown, codeInput: unknown) {
  const env = c.env;
  const email = validEmail(emailInput);
  if (isPrivate(env)) {
    // The same answer for a wrong passcode and an unknown person.
    if (!(await checkPasscode(c, codeInput)) || !(await mayEnter(env, email))) throw new UserError("That email and passcode don't match.");
    return signIn(c, email);
  }
  const code = String(codeInput ?? "").replace(/\D/g, "");
  await rateLimit(env, `try-ip:${ip(c)}`, 60, 3_600_000);
  const wrong = new UserError("That code isn't right, or it ran out. Check it, or send a new one.");
  // Counting the try first means parallel guesses can't get past the limit.
  const row = await env.DB.prepare(
    `UPDATE login_codes SET attempts = attempts + 1 WHERE id = (
       SELECT id FROM login_codes WHERE email = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1
     ) AND attempts < 5 RETURNING id, code_hash`,
  ).bind(email, Date.now()).first<{ id: string; code_hash: string }>();
  if (!row || row.code_hash !== (await hmac(env, `code:${row.id}:${code}`))) throw wrong;
  const used = await env.DB.prepare("UPDATE login_codes SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(Date.now(), row.id).run();
  if (!used.meta.changes) throw wrong;
  await signIn(c, email);
}

const mayEnter = async (env: Env, email: string) =>
  !isPrivate(env) || isAdmin(env, email) || Boolean(await env.DB.prepare(
    "SELECT 1 FROM invites WHERE email = ?1 AND expires_at > ?2 UNION SELECT 1 FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = ?1 LIMIT 1").bind(email, Date.now()).first());

/** Call only once the email address is proven. */
export async function signIn(c: C, email: string, name?: string) {
  const env = c.env;
  const now = Date.now();
  if (!(await mayEnter(env, email))) throw new UserError("This is a private test. Ask its owner to invite you.", 403);
  await env.DB.prepare("INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?) ON CONFLICT (email) DO UPDATE SET name = COALESCE(users.name, excluded.name)")
    .bind(id(), email, name?.slice(0, 100) ?? null, now).run();
  const user = (await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>())!;
  // Signing in with the invited address accepts the invitation.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO members (account_id, user_id, role, created_at) SELECT account_id, ?1, role, ?2 FROM invites WHERE email = ?3 AND expires_at > ?2 ON CONFLICT DO NOTHING`)
      .bind(user.id, now, email),
    env.DB.prepare("DELETE FROM invites WHERE email = ?").bind(email),
  ]);
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)").bind(await sha256(token), user.id, now + 30 * DAY, now).run();
  setCookie(c, COOKIE, token, { httpOnly: true, secure: secure(c), sameSite: "Lax", path: "/", maxAge: 30 * 86_400 });
}

export async function signOut(c: C) {
  const token = getCookie(c, COOKIE);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256(token)).run();
  deleteCookie(c, COOKIE, { path: "/", secure: secure(c) });
}

export async function currentUser(c: C): Promise<User | null> {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  return c.env.DB.prepare("SELECT u.id, u.email, u.name, u.checkin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?")
    .bind(await sha256(token), Date.now()).first<User>();
}

export const signedIn: MiddlewareHandler<App> = async (c, next) => {
  const user = await currentUser(c);
  if (!user) throw new UserError("Please sign in.", 401);
  c.set("user", user);
  await next();
};

/** A change must come from our own pages, not from another site using the person's sign-in. */
export const sameOrigin: MiddlewareHandler<App> = async (c, next) => {
  if (!["GET", "HEAD"].includes(c.req.method) && c.req.header("origin") !== new URL(c.req.url).origin)
    throw new UserError("That request didn't come from this app.", 403);
  await next();
};

const RANK: Record<Role, number> = { staff: 0, manager: 1, owner: 2 };

/** Loads the business only if this person may do this with it. Others get the same answer as for one that doesn't exist. */
export async function businessFor(c: C, need: Role, businessId = c.req.param("id")): Promise<Business & { role: Role }> {
  const b = await c.env.DB.prepare(
    `SELECT b.*, m.role, a.closes_at FROM businesses b JOIN members m ON m.account_id = b.account_id JOIN accounts a ON a.id = b.account_id
     WHERE b.id = ? AND m.user_id = ?`,
  ).bind(businessId ?? "", c.get("user").id).first<Business & { role: Role; closes_at: number | null }>();
  if (!b) throw new UserError("We couldn't find that business.", 404);
  if (RANK[b.role] < RANK[need]) throw new UserError(need === "owner" ? "Only the owner can do this." : "Ask a manager or the owner to do this.", 403);
  if (b.closes_at && c.req.method !== "GET") throw new UserError("This account is closing. Keep the account to make changes.", 409);
  return b;
}

/** Staff answer customers. Anything public needs a manager, including changing its words. */
export async function draftFor(c: C) {
  const draft = await c.env.DB.prepare("SELECT * FROM drafts WHERE id = ?").bind(c.req.param("draft") ?? "").first<Draft>();
  if (!draft) throw new UserError("We couldn't find that draft.", 404);
  const business = await businessFor(c, draft.kind === "lead_reply" ? "staff" : "manager", draft.business_id);
  return { draft, business };
}

export async function accountFor(c: C, need: Role) {
  const m = await c.env.DB.prepare(
    "SELECT m.account_id AS id, m.role, a.closes_at FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.account_id = ? AND m.user_id = ?",
  ).bind(c.req.param("account") ?? "", c.get("user").id).first<{ id: string; role: Role; closes_at: number | null }>();
  if (!m) throw new UserError("We couldn't find that account.", 404);
  if (RANK[m.role] < RANK[need]) throw new UserError("Only the owner can do this.", 403);
  return m;
}
