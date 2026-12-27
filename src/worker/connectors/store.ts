import type { Env } from "../env";
import { id, seal, unseal } from "../util";

export type Provider = "google" | "meta" | "cloudflare" | "wordpress";
export type Connection<S = any> = {
  id: string;
  business_id: string;
  provider: Provider;
  status: "choose" | "connected" | "signed_out";
  label: string;
  meta: any;
  secret: S;
  error: string | null;
};

const context = (businessId: string, provider: Provider) => `${businessId}:${provider}`;

export async function getConnection<S>(env: Env, businessId: string, provider: Provider): Promise<Connection<S> | null> {
  const row = await env.DB.prepare("SELECT * FROM connections WHERE business_id = ? AND provider = ?").bind(businessId, provider).first<any>();
  if (!row) return null;
  return { ...row, meta: JSON.parse(row.meta), secret: await unseal<S>(env, context(businessId, provider), row.secret) };
}

/** Only a connection that is ready to use. */
export async function live<S>(env: Env, businessId: string, provider: Provider) {
  const c = await getConnection<S>(env, businessId, provider);
  return c?.status === "connected" ? c : null;
}

export async function saveConnection(
  env: Env, businessId: string, provider: Provider,
  c: { status: Connection["status"]; label: string; meta: unknown; secret: unknown },
) {
  await env.DB.prepare(
    `INSERT INTO connections (id, business_id, provider, status, label, meta, secret, updated_at) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT (business_id, provider) DO UPDATE SET status = excluded.status, label = excluded.label, meta = excluded.meta,
       secret = excluded.secret, error = NULL, updated_at = excluded.updated_at`,
  ).bind(id(), businessId, provider, c.status, c.label, JSON.stringify(c.meta), await seal(env, context(businessId, provider), c.secret), Date.now()).run();
}

export async function markSignedOut(env: Env, businessId: string, provider: Provider, why: string) {
  await env.DB.prepare("UPDATE connections SET status = 'signed_out', error = ?, updated_at = ? WHERE business_id = ? AND provider = ?")
    .bind(why, Date.now(), businessId, provider).run();
}
