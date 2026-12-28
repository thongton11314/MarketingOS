import type { Business, Env } from "../env";
import { UserError } from "../env";
import { callJson, jsonBody, service, ServiceError } from "../http";
import { type Connection, live, markSignedOut, saveConnection } from "./store";

// Serving pages you don't own needs Meta's app review:
// https://developers.facebook.com/documentation/pages-api/overview
const SCOPES = "pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish";

type Page = { id: string; name: string; token: string; instagram: string | null };
type Secret = { pages: Page[] };

export const metaReady = (env: Env) => Boolean(env.META_APP_ID && env.META_APP_SECRET);
const graph = (env: Env) => `${service(env, "https://graph.facebook.com")}/${env.META_GRAPH_VERSION}`;

export function metaAuthUrl(env: Env, redirect: string, state: string) {
  const q = new URLSearchParams({ client_id: env.META_APP_ID!, redirect_uri: redirect, state, scope: SCOPES, response_type: "code" });
  return `${service(env, "https://www.facebook.com")}/${env.META_GRAPH_VERSION}/dialog/oauth?${q}`;
}

export async function finishMetaConnect(env: Env, business: Business, code: string, redirect: string) {
  const app = { client_id: env.META_APP_ID!, client_secret: env.META_APP_SECRET! };
  // The answers hold tokens, so these go in the body and never in an address that could be logged.
  const token = (params: Record<string, string>) =>
    callJson<{ access_token: string }>("Facebook", `${graph(env)}/oauth/access_token`, { method: "POST", body: new URLSearchParams({ ...app, ...params }) });
  const short = await token({ redirect_uri: redirect, code });
  const long = await token({ grant_type: "fb_exchange_token", fb_exchange_token: short.access_token });
  const { data = [] } = await callJson<{ data?: any[] }>("Facebook", `${graph(env)}/me/accounts?limit=100&fields=id,name,access_token,instagram_business_account`, {
    headers: { authorization: `Bearer ${long.access_token}` },
  });
  if (!data.length) throw new UserError("This Facebook sign-in doesn't manage any pages, or none were ticked. Try again and choose your page.");
  const pages: Page[] = data.map((p) => ({ id: p.id, name: p.name, token: p.access_token, instagram: p.instagram_business_account?.id ?? null }));
  await saveConnection(env, business.id, "meta", {
    status: "choose", label: "", secret: { pages }, meta: { pages: pages.map((p) => ({ id: p.id, name: p.name, instagram: Boolean(p.instagram) })) },
  });
}

export async function choosePage(env: Env, c: Connection<Secret>, pageId: string) {
  const page = c.secret.pages.find((p) => p.id === pageId);
  if (!page) throw new UserError("Choose one of the listed pages.");
  await saveConnection(env, c.business_id, "meta", {
    status: "connected", label: page.name, secret: { pages: [page] }, meta: { instagram: Boolean(page.instagram) },
  });
}

async function pageCall<T>(env: Env, businessId: string, run: (page: Page, headers: Record<string, string>) => Promise<T>): Promise<T> {
  const c = await live<Secret>(env, businessId, "meta");
  if (!c) throw new UserError("Facebook isn't connected.", 409);
  const page = c.secret.pages[0]!;
  try {
    return await run(page, { authorization: `Bearer ${page.token}` });
  } catch (e) {
    if (e instanceof ServiceError && (e.status === 401 || /access token/i.test(e.message))) {
      await markSignedOut(env, businessId, "meta", "Facebook signed you out.");
      throw new UserError("Facebook signed you out. Connect it again under Settings.", 409);
    }
    throw e;
  }
}

export const postToFacebook = (env: Env, businessId: string, message: string, image?: string) =>
  pageCall(env, businessId, async (page, headers) => {
    const r = image
      ? await callJson<{ id: string; post_id?: string }>("Facebook", `${graph(env)}/${page.id}/photos`, jsonBody({ url: image, message }, headers))
      : await callJson<{ id: string; post_id?: string }>("Facebook", `${graph(env)}/${page.id}/feed`, jsonBody({ message }, headers));
    return r.post_id ?? r.id;
  });

export const deleteFacebookPost = (env: Env, businessId: string, postId: string) =>
  pageCall(env, businessId, (_page, headers) => callJson("Facebook", `${graph(env)}/${postId}`, { method: "DELETE", headers }));

export const postToInstagram = (env: Env, businessId: string, caption: string, image: string) =>
  pageCall(env, businessId, async (page, headers) => {
    if (!page.instagram) throw new UserError("This Facebook page has no Instagram business account linked to it.", 409);
    const box = await callJson<{ id: string }>("Instagram", `${graph(env)}/${page.instagram}/media`, jsonBody({ image_url: image, caption }, headers));
    for (let i = 0; i < 8; i++) {
      const s = await callJson<{ status_code: string }>("Instagram", `${graph(env)}/${box.id}?fields=status_code`, { headers });
      if (s.status_code === "FINISHED") {
        const r = await callJson<{ id: string }>("Instagram", `${graph(env)}/${page.instagram}/media_publish`, jsonBody({ creation_id: box.id }, headers));
        return r.id;
      }
      if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new UserError("Instagram couldn't use that photo. It needs a public JPEG link.");
      await new Promise((done) => setTimeout(done, 2500));
    }
    throw new UserError("Instagram is still working on the photo. Try again in a minute.");
  });
