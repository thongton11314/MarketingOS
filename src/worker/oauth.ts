import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { type App, businessFor, currentUser, signIn } from "./auth";
import { finishGoogleConnect, googleAuthUrl, googleReady, googleTokens, readIdToken } from "./connectors/google";
import { finishMetaConnect, metaAuthUrl, metaReady } from "./connectors/meta";
import { UserError } from "./env";
import { ServiceError } from "./http";
import { log, randomToken, sha256 } from "./util";

export const oauth = new Hono<App>();
const COOKIE = "mos_oauth";
const base = (url: string) => new URL(url).origin;

async function begin(c: any, provider: string, userId: string | null, businessId: string | null) {
  const state = randomToken();
  await c.env.DB.prepare("INSERT INTO oauth_states (id, provider, user_id, business_id, expires_at) VALUES (?,?,?,?,?)")
    .bind(await sha256(state), provider, userId, businessId, Date.now() + 600_000).run();
  // The cookie proves that the same browser that started also finishes.
  setCookie(c, COOKIE, state, { httpOnly: true, secure: c.req.url.startsWith("https:"), sameSite: "Lax", path: "/oauth", maxAge: 600 });
  return state;
}

async function finish(c: any, provider: string) {
  const state = c.req.query("state") ?? "";
  const cookie = getCookie(c, COOKIE);
  deleteCookie(c, COOKIE, { path: "/oauth" });
  const row = await c.env.DB.prepare("DELETE FROM oauth_states WHERE id = ? AND provider = ? AND expires_at > ? RETURNING user_id, business_id")
    .bind(await sha256(state), provider, Date.now()).first();
  if (!state || state !== cookie || !row) throw new UserError("That sign-in took too long or was started somewhere else. Try again.");
  const code = c.req.query("code");
  if (!code) throw new UserError("You didn't finish signing in, so nothing was connected.");
  return { code: code as string, userId: row.user_id as string | null, businessId: row.business_id as string | null };
}

oauth.get("/google/login", async (c) => {
  if (!googleReady(c.env)) throw new UserError("Google sign-in isn't set up yet.", 503);
  return c.redirect(googleAuthUrl(c.env, `${base(c.req.url)}/oauth/google/callback`, await begin(c, "google", null, null), false));
});

oauth.get("/:provider/connect/:id", async (c) => {
  const user = await currentUser(c);
  if (!user) return c.redirect("/login");
  c.set("user", user);
  const b = await businessFor(c, "owner");
  const provider = c.req.param("provider");
  const redirect = `${base(c.req.url)}/oauth/${provider}/callback`;
  if (provider === "google" && googleReady(c.env)) return c.redirect(googleAuthUrl(c.env, redirect, await begin(c, "google", user.id, b.id), true));
  if (provider === "meta" && metaReady(c.env)) return c.redirect(metaAuthUrl(c.env, redirect, await begin(c, "meta", user.id, b.id)));
  throw new UserError("This connection isn't set up yet.", 503);
});

oauth.get("/:provider/callback", async (c) => {
  const provider = c.req.param("provider");
  if (provider !== "google" && provider !== "meta") return c.notFound();
  const redirect = `${base(c.req.url)}/oauth/${provider}/callback`;
  let businessId: string | null = null;
  try {
    const done = await finish(c, provider);
    businessId = done.businessId;
    if (!done.userId) {
      const t = await googleTokens(c.env, { grant_type: "authorization_code", code: done.code, redirect_uri: redirect });
      const who = readIdToken(c.env, t.id_token ?? "");
      await signIn(c, who.email, who.name);
      return c.redirect("/app");
    }
    const user = await currentUser(c);
    if (user?.id !== done.userId) throw new UserError("Sign in again, then connect.");
    c.set("user", user);
    const b = await businessFor(c, "owner", done.businessId!);
    if (provider === "google") {
      await finishGoogleConnect(c.env, b, await googleTokens(c.env, { grant_type: "authorization_code", code: done.code, redirect_uri: redirect }));
    } else {
      await finishMetaConnect(c.env, b, done.code, redirect);
    }
    await log(c.env, { account: b.account_id, business: b.id, actor: user.email, action: "Connected", detail: provider === "google" ? "Google" : "Facebook and Instagram" });
    return c.redirect(`/app/settings/connections?business=${b.id}`);
  } catch (e) {
    if (!(e instanceof UserError || e instanceof ServiceError)) console.error("oauth", provider, e);
    const message = e instanceof UserError || e instanceof ServiceError ? e.message : "That didn't work. Try again.";
    const q = new URLSearchParams({ problem: message, ...(businessId ? { business: businessId } : {}) });
    return c.redirect(`${businessId ? "/app/settings/connections" : "/login"}?${q}`);
  }
});
