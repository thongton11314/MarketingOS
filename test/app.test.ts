import { afterEach, describe, expect, it } from "vitest";
import { breakService, calls, fixServices, newOwner, Person, runSchedule, until } from "./client";
import { APP, OUTSIDE } from "./start";

afterEach(fixServices);
const WEEKS_AGO = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
const FACTS = { services: "Gel manicure, $45", phone: "(217) 555-0142", address: "12 Willow Street, Springfield, IL 62701" };
const connectGoogle = async (owner: Person, id: string) => {
  await owner.follow(`/oauth/google/connect/${id}`);
  await owner.do("POST", `/businesses/${id}/connections/google`, { choice: "locations/11" });
};

describe("signing in", () => {
  it("stops after five wrong codes, even when the sixth is right", async () => {
    const p = new Person();
    const { devCode } = await p.do("POST", "/auth/code", { email: "guess@example.com" });
    const wrong = devCode === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect((await p.try("POST", "/auth/verify", { email: "guess@example.com", code: wrong })).status).toBe(400);
    expect((await p.try("POST", "/auth/verify", { email: "guess@example.com", code: devCode })).status).toBe(400);
  });
  it("uses a code once", async () => {
    const p = new Person();
    const { devCode: code } = await p.do("POST", "/auth/code", { email: "once@example.com" });
    await p.do("POST", "/auth/verify", { email: "once@example.com", code });
    expect((await new Person().try("POST", "/auth/verify", { email: "once@example.com", code })).status).toBe(400);
  });
  it("signs in with Google", async () => {
    const p = new Person();
    expect(await p.follow("/oauth/google/login")).toBe(`${APP}/app`);
    expect((await p.do("GET", "/me")).email).toBe("google.owner@example.com");
  });
  it("refuses a Google answer that another browser started", async () => {
    const start = await new Person().raw("/oauth/google/login");
    const back = (await fetch(start.headers.get("location")!, { redirect: "manual" })).headers.get("location")!;
    const victim = new Person();
    await victim.raw(back);
    expect((await victim.try("GET", "/me")).status).toBe(401);
  });
  it("refuses changes sent from another website, and forgets you after logging out", async () => {
    const { owner } = await newOwner(false);
    const res = await owner.raw("/api/me", { method: "PATCH", body: "{}", headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    await owner.do("POST", "/auth/logout", {});
    expect((await owner.try("GET", "/me")).status).toBe(401);
  });
});

describe("the website check", () => {
  it("finds real problems without an account", async () => {
    const r = await new Person().do("POST", "/report", { url: OUTSIDE.replace("http://", "") }); // typed without http, on a site that has no https
    expect(r.name).toBe("Home");
    expect(r.type).toBe("salon");
    expect(r.facts.phone).toBe("(217) 555-0142");
    expect(r.findings.map((f: any) => f.id)).toEqual(expect.arrayContaining(["https", "broken", "titles", "details", "photos", "sitemap"]));
    expect(r.findings.map((f: any) => f.id)).not.toContain("call");
  });
  it("explains a site that keeps redirecting", async () => {
    const r = await new Person().try("POST", "/report", { url: `${OUTSIDE}/loop` });
    expect(r).toMatchObject({ status: 400, data: { error: expect.stringContaining("redirecting") } });
  });
});

describe("setting up", () => {
  it("reads facts from the site and drops a price the site doesn't show", async () => {
    const { owner, id } = await newOwner();
    const b = await owner.do("GET", `/businesses/${id}`);
    expect(b.facts.services).toBe("Gel manicure, $45\nSpa pedicure, $55\nPolish change, $18");
    expect(b.agents).toHaveLength(6);
    expect(b.agents.every((a: any) => a.level === "ask")).toBe(true);
  });
});

describe("who can do what", () => {
  it("hides one account from another", async () => {
    const { owner, id } = await newOwner(false);
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    const [draft] = await owner.do("GET", "/drafts");
    const account = (await owner.do("GET", "/me")).accounts[0].id;
    const { owner: other } = await newOwner(false);
    for (const [method, path, body] of [
      ["GET", `/businesses/${id}`], ["PATCH", `/businesses/${id}`, { name: "Mine" }], ["DELETE", `/businesses/${id}`, { name: "No Site Shop" }], ["GET", `/businesses/${id}/customers`],
      ["GET", `/businesses/${id}/insights`], ["GET", `/businesses/${id}/reviews`], ["POST", `/businesses/${id}/agents/content/run`, {}], ["PATCH", `/drafts/${draft.id}`, { body: draft.body }],
      ["POST", `/drafts/${draft.id}/approve`, {}], ["GET", `/accounts/${account}/people`], ["GET", `/accounts/${account}/export`], ["POST", `/accounts/${account}/closing`, { close: true }],
      ["DELETE", `/businesses/${id}/connections/google`, {}], ["GET", "/admin"], ["PATCH", "/admin", { stopped: true }],
    ] as [string, string, unknown?][]) expect([path, (await other.try(method, path, body)).status]).toEqual([path, 404]);
    expect(await other.do("GET", `/drafts?business=${id}`)).toEqual([]);
  });

  it("lets staff answer customers but not approve posts or change facts", async () => {
    const { owner, id } = await newOwner(false);
    const account = (await owner.do("GET", "/me")).accounts[0].id;
    const email = `staff-${id}@example.com`;
    await owner.do("POST", `/accounts/${account}/invites`, { email, role: "staff" });
    const staff = await new Person().signIn(email);
    expect((await staff.do("GET", "/me")).businesses).toMatchObject([{ id, role: "staff" }]);
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    const [post] = await staff.do("GET", "/drafts");
    expect((await staff.try("POST", `/drafts/${post.id}/approve`, {})).status).toBe(403);
    expect((await staff.try("PATCH", `/drafts/${post.id}`, { body: post.body })).status).toBe(403);
    expect((await staff.try("PATCH", `/businesses/${id}`, { facts: { phone: "1" } })).status).toBe(403);
    expect((await staff.try("GET", `/accounts/${account}/export`)).status).toBe(403);
    await staff.do("POST", `/businesses/${id}/leads`, { name: "Kim", email: "kim@example.com", message: "Do you take walk-ins?" });
    const reply = (await staff.do("GET", "/drafts")).find((d: any) => d.kind === "lead_reply");
    expect((await staff.do("POST", `/drafts/${reply.id}/approve`, {})).status).toBe("published");
    const me = (await owner.do("GET", `/accounts/${account}/people`)).people.find((p: any) => p.email === email);
    await owner.do("DELETE", `/accounts/${account}/people/${me.id}`, {});
    expect((await staff.do("GET", "/me")).businesses).toEqual([]);
  });
});

describe("drafts", () => {
  it("waits for the owner, flags what isn't a saved fact, and lets them fix it", async () => {
    const { owner, id } = await newOwner(false);
    await owner.do("PATCH", `/businesses/${id}`, { facts: FACTS });
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    let [d] = await owner.do("GET", `/drafts?business=${id}`);
    expect(d).toMatchObject({ status: "waiting", checks: [] });
    await owner.do("POST", `/drafts/${d.id}/rewrite`, { note: "Only $999 today." });
    [d] = await owner.do("GET", `/drafts?business=${id}`);
    expect(d.checks).toEqual(["$999 isn't in your saved prices or offers."]);
    await owner.do("PATCH", `/drafts/${d.id}`, { body: { ...d.body, google: "Gel manicure, $45." } });
    [d] = await owner.do("GET", `/drafts?business=${id}`);
    expect(d.checks).toEqual([]);
    expect((await owner.do("POST", `/drafts/${d.id}/approve`, {})).status).toBe("ready"); // nothing is connected, so it's posted by hand
    await owner.do("POST", `/drafts/${d.id}/posted`, {});
    expect(await owner.do("GET", `/drafts?business=${id}`)).toEqual([]);
  });

  it("tells the agent why an earlier draft was turned down", async () => {
    const { owner, id } = await newOwner(false);
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    const [d] = await owner.do("GET", `/drafts?business=${id}`);
    await owner.do("POST", `/drafts/${d.id}/reject`, { reason: `Too pushy ${id}` });
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    expect((await calls("api.anthropic.com")).at(-1)!.body.messages[0].content).toContain(`Too pushy ${id}`);
  });

  it("publishes once when two people tap at the same time, and can be undone", async () => {
    const { owner, id } = await newOwner(false);
    await connectGoogle(owner, id);
    await owner.follow(`/oauth/meta/connect/${id}`);
    await owner.do("POST", `/businesses/${id}/connections/meta`, { choice: "501" });
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    const [d] = await owner.do("GET", `/drafts?business=${id}`);
    await owner.do("PATCH", `/drafts/${d.id}`, { body: { ...d.body, google: `Only here ${id}`, image_url: "https://shop.example/a.jpg" } });
    const both = await Promise.all([1, 2, 3].map(() => owner.try("POST", `/drafts/${d.id}/approve`, {})));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await calls("mybusiness.googleapis.com", "/localPosts")).filter((c) => c.body.summary === `Only here ${id}`)).toHaveLength(1);
    expect(await calls("graph.facebook.com", "/601/media_publish")).toHaveLength(1);
    const [done] = await owner.do("GET", `/drafts?business=${id}&view=history`);
    expect(done).toMatchObject({ status: "published", canUndo: true });
    const undone = await owner.do("POST", `/drafts/${d.id}/undo`, {});
    expect(undone.left).toContain("Instagram");
    expect((await calls("mybusiness.googleapis.com", "/localPosts/")).at(-1)!.method).toBe("DELETE");
  });

  it("doesn't repeat what already went out when part of it fails", async () => {
    const { owner, id } = await newOwner(false);
    await connectGoogle(owner, id);
    await owner.follow(`/oauth/meta/connect/${id}`);
    await owner.do("POST", `/businesses/${id}/connections/meta`, { choice: "501" });
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    const [d] = await owner.do("GET", `/drafts?business=${id}`);
    await owner.do("PATCH", `/drafts/${d.id}`, { body: { ...d.body, google: `Part ${id}` } });
    await breakService("/501/feed");
    expect((await owner.do("POST", `/drafts/${d.id}/approve`, {})).status).toBe("failed");
    expect((await owner.do("GET", `/drafts?business=${id}`))[0].error).toContain("Facebook said");
    await fixServices();
    expect((await owner.do("POST", `/drafts/${d.id}/approve`, {})).status).toBe("published");
    expect((await calls("mybusiness.googleapis.com", "/localPosts")).filter((c) => c.body.summary === `Part ${id}`)).toHaveLength(1);
  });
});

describe("reviews", () => {
  it("answers only easy reviews alone, and only when the owner says so", async () => {
    const { owner, id } = await newOwner(false);
    await owner.do("PATCH", `/businesses/${id}`, { facts: FACTS });
    await owner.do("PATCH", `/businesses/${id}/agents/reviews`, { level: "easy" });
    expect((await owner.try("PATCH", `/businesses/${id}/agents/content`, { level: "easy" })).status).toBe(400);
    await connectGoogle(owner, id);
    await owner.do("POST", `/businesses/${id}/agents/reviews/run`, {});
    const waiting = await owner.do("GET", `/drafts?business=${id}`);
    expect(waiting.map((d: any) => d.target.rating)).toEqual([2]);
    const [sent] = await owner.do("GET", `/drafts?business=${id}&view=history`);
    expect(sent).toMatchObject({ status: "published", decidedBy: "Reviews agent", target: { rating: 5 } });
    await owner.do("POST", `/drafts/${sent.id}/undo`, {});
    // Looking again doesn't write a second reply to the same review.
    await owner.do("POST", `/businesses/${id}/agents/reviews/run`, {});
    expect(await owner.do("GET", `/drafts?business=${id}`)).toHaveLength(1);
  });
});

describe("connections", () => {
  it("brings in Google's numbers and says so when the sign-in stops working", async () => {
    const { owner, id } = await newOwner();
    await connectGoogle(owner, id);
    const n = await owner.do("GET", `/businesses/${id}/insights`);
    expect(n.google.metrics.CALL_CLICKS).toEqual({ now: 28 * 4, before: 28 * 3 });
    expect(n.searches[0]).toMatchObject({ term: "nail salon springfield", position: 6.2, previous_position: 9.2 });
    await breakService("mybusiness.googleapis.com", 401);
    expect((await owner.try("POST", `/businesses/${id}/agents/reviews/run`, {})).status).toBe(409);
    expect((await owner.do("GET", `/businesses/${id}`)).connections[0]).toMatchObject({ status: "signed_out", error: "Google signed you out." });
  });
  it("checks WordPress and Cloudflare before saving, and never sends secrets back", async () => {
    const { owner, id } = await newOwner();
    const wp = { site: OUTSIDE, user: "editor", password: "wrong" };
    expect((await owner.try("POST", `/businesses/${id}/connections/wordpress`, wp)).status).toBe(400);
    await owner.do("POST", `/businesses/${id}/connections/wordpress`, { ...wp, password: "good password" });
    await owner.do("POST", `/businesses/${id}/connections/cloudflare`, { token: "cf-secret-token" });
    const b = await owner.do("GET", `/businesses/${id}`);
    const account = (await owner.do("GET", "/me")).accounts[0].id;
    expect(b.connections.map((c: any) => c.status)).toEqual(["connected", "connected"]);
    expect(JSON.stringify([b, await owner.do("GET", `/accounts/${account}/export`)])).not.toMatch(/goodpassword|cf-secret-token/);
    await owner.do("POST", `/businesses/${id}/agents/seo/run`, {});
    const page = (await owner.do("GET", `/drafts?business=${id}`)).find((d: any) => d.kind === "page");
    expect((await owner.do("POST", `/drafts/${page.id}/approve`, {})).status).toBe("published");
    expect((await calls("wordpress", "/pages")).at(-1)!.body).toMatchObject({ status: "publish", content: expect.stringContaining("<h2>") });
  });
});

describe("the website tag", () => {
  const phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/604.1";
  const hit = (k: string, t: string, p = "/", extra: Record<string, string> = {}, r = "https://www.google.com/") =>
    fetch(`${APP}/e`, { method: "POST", body: JSON.stringify({ k, t, p, r, s: "", g: 0 }), headers: { origin: OUTSIDE, "user-agent": phone, ...extra } });

  it("counts people from the owner's site only, and keeps where they came from", async () => {
    const { owner, id } = await newOwner();
    const { tagKey } = await owner.do("GET", `/businesses/${id}`);
    await hit(tagKey, "view");
    await hit(tagKey, "view", "/services?name=secret", {}, `${OUTSIDE}/`);
    await hit(tagKey, "call", "/services");
    await hit(tagKey, "view", "/", { "user-agent": `${phone} other` }, "");
    await hit(tagKey, "view", "/", { origin: "https://elsewhere.example" });
    await hit(tagKey, "view", "/", { "user-agent": "Googlebot/2.1" });
    await hit(tagKey, "nonsense");
    await hit("wrong-key", "view");
    expect((await fetch(`${APP}/e`, { method: "POST", body: "not json" })).status).toBe(204);
    const { site, tagSeenAt } = await owner.do("GET", `/businesses/${id}/insights?days=7`);
    expect(tagSeenAt).toBeGreaterThan(0);
    expect(site).toMatchObject({ visits: 2, taps: 1 });
    expect(site.sources).toEqual(expect.arrayContaining([{ source: "Google", visits: 1, taps: 1 }, { source: "Direct", visits: 1, taps: 0 }]));
    expect(site.pages.map((p: any) => p.path).sort()).toEqual(["/", "/services"]);
  });
});

describe("customer emails", () => {
  it("goes only to people who said yes, and stops when they leave", async () => {
    const { owner, id } = await newOwner(false);
    await owner.do("PATCH", `/businesses/${id}`, { facts: FACTS });
    const add = (name: string, consent: boolean, lastVisit = WEEKS_AGO) =>
      owner.try("POST", `/businesses/${id}/contacts`, { name, email: `${name}-${id}@example.com`.toLowerCase(), consent, source: consent ? "Signed at the desk" : "", lastVisit });
    for (const [n, yes] of [["Ana", true], ["Ben", false], ["Cy", true]] as const) expect((await add(n, yes)).status).toBe(200);
    await add("Di", true, new Date().toISOString().slice(0, 10)); // came in today
    expect((await owner.try("POST", `/businesses/${id}/contacts`, { name: "No", email: "no@example.com", consent: true, source: "" })).status).toBe(400);
    await owner.do("POST", `/businesses/${id}/agents/campaigns/run`, {});
    const [d] = await owner.do("GET", `/drafts?business=${id}`);
    expect(d.title).toBe("Email to win back 2 customers");
    expect((await owner.do("POST", `/drafts/${d.id}/approve`, {})).status).toBe("sending");
    await runSchedule();
    const mine = async () => (await calls("api.resend.com")).filter((c) => c.body.to[0].includes(id));
    await until(async () => (await mine()).length >= 2);
    await until(async () => (await owner.do("GET", `/drafts?business=${id}&view=history`))[0].status === "published");
    await runSchedule();
    const mail = await mine();
    expect(mail.map((m) => m.body.to[0].split("-")[0]).sort()).toEqual(["ana", "cy"]);
    const ana = mail.find((m) => m.body.to[0].startsWith("ana"))!.body;
    expect(ana.text).toContain("Hi Ana,");
    expect(ana.text).toContain(FACTS.address);
    const link = /Unsubscribe: (\S+)/.exec(ana.text)![1]!;
    expect(ana.headers["List-Unsubscribe"]).toBe(`<${link}>`);
    // Opening the link must not unsubscribe. Mail scanners open links.
    await fetch(link);
    const yes = async () => (await owner.do("GET", `/businesses/${id}/customers`)).totals.yes;
    expect(await yes()).toBe(3);
    expect((await fetch(link, { method: "POST", body: "List-Unsubscribe=One-Click" })).status).toBe(200);
    expect(await yes()).toBe(2);
    expect(await add("Ana", true)).toMatchObject({ status: 409 });
  });

  it("takes a message from the contact form, and drafts a reply on schedule", async () => {
    const { owner, id } = await newOwner(false);
    const { tagKey } = await owner.do("GET", `/businesses/${id}`);
    const send = (fields: Record<string, string>) => fetch(`${APP}/f/${tagKey}`, { method: "POST", body: new URLSearchParams(fields) });
    await send({ name: "Bot", email: "bot@example.com", message: "Buy", company: "Spam Inc" });
    const sent = await send({ name: "Mo <b>", email: `mo-${id}@example.com`, message: "Are you open Monday?", offers: "yes" });
    expect(await sent.text()).toContain("we got it");
    await runSchedule();
    const reply = await until(async () => (await owner.do("GET", `/drafts?business=${id}`)).find((d: any) => d.kind === "lead_reply"));
    expect(reply.title).toBe("Answer Mo <b>");
    const c = await owner.do("GET", `/businesses/${id}/customers`);
    expect(c.leads).toHaveLength(1);
    expect(c.contacts).toMatchObject([{ consent: 1, consent_source: "Contact form" }]);
  });
});

describe("spending and closing", () => {
  it("stops writing at the limit or on emergency stop, but still lets approved work out", async () => {
    const admin = await new Person().signIn("admin@example.com");
    const { owner, id } = await newOwner(false);
    await owner.do("POST", `/businesses/${id}/agents/content/run`, {});
    const run = () => owner.try("POST", `/businesses/${id}/agents/content/run`, {});
    try {
      await admin.do("PATCH", "/admin", { businessLimit: 1 });
      expect(await run()).toMatchObject({ status: 503, data: { error: expect.stringContaining("for the month") } });
      await admin.do("PATCH", "/admin", { businessLimit: 500, limit: 1 });
      expect(await run()).toMatchObject({ status: 503, data: { error: expect.stringContaining("spending limit") } });
      await admin.do("PATCH", "/admin", { limit: 5000, stopped: true });
      expect(await run()).toMatchObject({ status: 503, data: { error: expect.stringContaining("stopped") } });
      const [d] = await owner.do("GET", `/drafts?business=${id}`);
      expect((await owner.do("POST", `/drafts/${d.id}/approve`, {})).status).toBe("ready");
    } finally {
      await admin.do("PATCH", "/admin", { limit: 5000, businessLimit: 500, stopped: false });
    }
    // 1,500 tokens in and 400 out at $4 and $20 a million.
    const a = await admin.do("GET", "/admin");
    expect(a.accounts.find((x: any) => x.cost === 14_000)).toBeTruthy();
  });

  it("stops the agents while an account is closing, and can be kept", async () => {
    const { owner, id } = await newOwner(false);
    const account = (await owner.do("GET", "/me")).accounts[0].id;
    await owner.do("POST", `/accounts/${account}/closing`, { close: true });
    expect((await owner.try("POST", `/businesses/${id}/agents/content/run`, {})).status).toBe(409);
    await owner.do("POST", `/accounts/${account}/closing`, { close: false });
    expect((await owner.try("POST", `/businesses/${id}/agents/content/run`, {})).status).toBe(200);
  });
});
