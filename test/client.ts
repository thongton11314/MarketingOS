import { APP, OUTSIDE } from "./start";

let seq = 0;
/** One person's browser: keeps its own cookies and sends the header a browser would. */
export class Person {
  cookies = new Map<string, string>();
  readonly ip = `203.0.113.${++seq}`;

  async raw(path: string, init: RequestInit = {}) {
    const res = await fetch(path.startsWith("http") ? path : APP + path, {
      redirect: "manual", ...init,
      headers: { origin: APP, "cf-connecting-ip": this.ip, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "), ...(init.headers as Record<string, string>) },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=") as [string, string];
      if (v) this.cookies.set(k, v); else this.cookies.delete(k);
    }
    return res;
  }
  async try(method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
    const res = await this.raw(`/api${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
    return { status: res.status, data: await res.json() };
  }
  async do(method: string, path: string, body?: unknown): Promise<any> {
    const r = await this.try(method, path, body);
    if (r.status !== 200) throw new Error(`${method} ${path}: ${r.status} ${r.data.error}`);
    return r.data;
  }
  async signIn(email: string) {
    const { devCode } = await this.do("POST", "/auth/code", { email });
    await this.do("POST", "/auth/verify", { email, code: devCode });
    return this;
  }
  /** Follows the whole sign-in trip to Google or Facebook and back. */
  async follow(path: string) {
    let url = APP + path;
    for (let i = 0; i < 6; i++) {
      const res = await this.raw(url);
      const next = res.headers.get("location");
      if (!next) return url;
      url = new URL(next, url).href;
      if (url.includes("/app")) return url;
    }
    throw new Error("Too many redirects");
  }
}

export const newOwner = async (site = true) => {
  const owner = await new Person().signIn(`owner${++seq}-${Date.now()}@example.com`);
  const { id } = await owner.do("POST", "/businesses", site ? { website: OUTSIDE, type: "salon", timezone: "America/Chicago" } : { name: "No Site Shop", type: "shop" });
  return { owner, id: id as string };
};

const outside = (path: string, body?: unknown) =>
  fetch(OUTSIDE + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
export const calls = async (service: string, path = "") =>
  ((await outside("/_calls")) as { service: string; method: string; path: string; body: any }[]).filter((c) => c.service === service && c.path.includes(path));
export const breakService = (match: string, status = 500) => outside("/_fail", { match, status });
export const fixServices = () => outside("/_fail", {});

export const runSchedule = async () => {
  const res = await fetch(`${APP}/cdn-cgi/handler/scheduled`);
  if (!res.ok) throw new Error(`The schedule didn't run: ${res.status}`);
};

export async function until<T>(what: () => Promise<T | false | undefined | null>): Promise<T> {
  for (let i = 0; i < 60; i++) {
    const found = await what();
    if (found) return found;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("It never happened.");
}
