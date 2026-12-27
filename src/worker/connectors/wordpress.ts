import { pageToHtml } from "../../shared/page";
import type { Business, Env } from "../env";
import { UserError } from "../env";
import { callJson, jsonBody, publicUrl, ServiceError } from "../http";
import { live, markSignedOut, saveConnection } from "./store";

type Secret = { user: string; password: string };
const auth = (s: Secret) => ({ authorization: `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`${s.user}:${s.password}`)))}` });

export async function connectWordpress(env: Env, business: Business, site: string, user: string, password: string) {
  const url = publicUrl(env, site || business.website || "");
  if (url.protocol !== "https:" && env.DEV_MODE !== "1") throw new UserError("WordPress has to use https, so the password isn't sent in the open.");
  const base = url.origin + url.pathname.replace(/\/(wp-admin.*)?$/, "");
  const secret = { user: user.trim(), password: password.replace(/\s/g, "") };
  let me: { name?: string; capabilities?: Record<string, boolean> };
  try {
    me = await callJson("WordPress", `${base}/wp-json/wp/v2/users/me?context=edit`, { headers: auth(secret), redirect: "manual" });
  } catch (e) {
    if (e instanceof ServiceError && (e.status === 401 || e.status === 403))
      throw new UserError("WordPress didn't accept that. Use an application password, not your normal one.");
    if (e instanceof ServiceError) throw new UserError("We couldn't reach WordPress at that address.");
    throw e;
  }
  if (!me.capabilities?.publish_pages) throw new UserError("That WordPress user can't publish pages. Use an editor or administrator.");
  await saveConnection(env, business.id, "wordpress", { status: "connected", label: url.host, meta: { base }, secret });
}

async function wp<T>(env: Env, businessId: string, path: string, body: unknown): Promise<T> {
  const c = await live<Secret>(env, businessId, "wordpress");
  if (!c) throw new UserError("WordPress isn't connected.", 409);
  try {
    return await callJson<T>("WordPress", c.meta.base + path, { ...jsonBody(body, auth(c.secret)), redirect: "manual" });
  } catch (e) {
    if (e instanceof ServiceError && e.status === 401) {
      await markSignedOut(env, businessId, "wordpress", "WordPress stopped accepting the password.");
      throw new UserError("WordPress stopped accepting the password. Connect it again under Settings.", 409);
    }
    throw e;
  }
}

export const publishPage = (env: Env, businessId: string, p: { title: string; body: string; description: string }) =>
  wp<{ id: number; link: string }>(env, businessId, "/wp-json/wp/v2/pages", {
    title: p.title, content: pageToHtml(p.body), excerpt: p.description, status: "publish",
  });

export const hidePage = (env: Env, businessId: string, pageId: number) =>
  wp(env, businessId, `/wp-json/wp/v2/pages/${pageId}`, { status: "draft" });
