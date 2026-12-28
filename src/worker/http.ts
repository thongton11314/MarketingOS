import { type Env, UserError } from "./env";

const PRIVATE_V4 = /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;

/** Turns what an owner typed into a web address we are willing to open. */
export function publicUrl(env: Env, input: string): URL {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new UserError("That doesn't look like a web address. Try something like mybusiness.com.");
  }
  if (env.DEV_MODE === "1") return url;
  const h = url.hostname.toLowerCase();
  const blocked =
    !/^https?:$/.test(url.protocol) || url.port || url.username || !h.includes(".") || h.startsWith("[") ||
    /^[\d.]+$/.test(h) || PRIVATE_V4.test(h) || /\.(local|internal|localhost|test|home\.arpa)$/.test(h);
  if (blocked) throw new UserError("We can only read public websites. Check the address and try again.");
  return url;
}

export type Page = { url: URL; status: number; type: string; body: string; ms: number };

/** Opens a public page, following redirects by hand so each hop is checked too. */
export async function openPage(env: Env, start: URL, maxBytes = 1_500_000): Promise<Page> {
  let url = start;
  const began = Date.now();
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, {
      redirect: "manual",
      headers: { "user-agent": "MarketingOS-SiteCheck/1.0", accept: "text/html,application/xhtml+xml,*/*;q=0.5" },
      signal: AbortSignal.timeout(12_000),
    });
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next) {
      await res.body?.cancel();
      url = publicUrl(env, new URL(next, url).href);
      continue;
    }
    const ms = Date.now() - began;
    return { url, status: res.status, type: res.headers.get("content-type") ?? "", body: await readUpTo(res, maxBytes), ms };
  }
  throw new UserError("That address keeps redirecting, so we couldn't open it.");
}

async function readUpTo(res: Response, max: number) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (size >= max) {
      await reader.cancel();
      return text;
    }
  }
}

/** The address of an outside service, or the local stand-in when testing. */
export const service = (env: Env, origin: string) =>
  env.DEV_MODE === "1" && env.FAKE_SERVICES ? `${env.FAKE_SERVICES}/${new URL(origin).hostname}` : origin;

export class ServiceError extends Error {
  constructor(readonly service: string, readonly status: number, message: string) {
    super(message);
  }
}

/** Calls an outside service and returns its JSON, or throws a ServiceError with its own words. */
export async function callJson<T>(name: string, url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(25_000) });
  } catch {
    throw new ServiceError(name, 0, `${name} didn't answer in time.`);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {}
  if (!res.ok || data === null) {
    const said = data?.error?.message ?? data?.error_description ?? data?.errors?.[0]?.message ?? data?.message ?? `error ${res.status}`;
    throw new ServiceError(name, res.status, `${name} said: ${String(said).slice(0, 300)}`);
  }
  return data as T;
}

export const jsonBody = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
