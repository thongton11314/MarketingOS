import { useState } from "react";
import { AGENTS, type AgentId, BUSINESS_TYPES, type BusinessType, FACTS, type Level, type Role } from "../../shared/catalog";
import { call, day, Field, go, Link, Loading, many, Pick, submit, useAction, useLoad, useToast, useUrl, when } from "../lib";
import { type Biz, type Screen, Subs, Title } from "./Owner";

const SUBS = [["connections", "Connections"], ["agents", "Agents"], ["facts", "Facts"], ["people", "People"], ["account", "Account"]] as const;

export function Settings(p: Screen) {
  const now = SUBS.some(([k]) => k === p.sub) ? p.sub : "connections";
  const [title, sub] = {
    connections: ["Connect what you have", "Google is enough to start. The rest adds more detail."],
    agents: ["One team for every business", "The same six agents, each using this business's own facts."],
    facts: ["What the agents know", "They use these facts, and never make up a price."],
    people: ["Your team", "Share the work without sharing your password."],
    account: ["Your account", "Free, with every agent and every screen."],
  }[now as "facts"]!;
  return (
    <><Title sub={sub}>{title}</Title><main className="wrap"><Subs tab="settings" now={now} items={SUBS} businessId={p.biz.id} />
      {now === "connections" && <Connections {...p} />}{now === "agents" && <Agents {...p} />}{now === "facts" && <Facts key={p.biz.id} {...p} />}{now === "people" && <People {...p} />}{now === "account" && <Account {...p} />}
    </main></>
  );
}

function Connections({ biz, reload }: Screen) {
  const config = useLoad("/config");
  const said = useUrl().searchParams.get("problem");
  const say = useToast();
  const { alert, run } = useAction();
  const tag = `<script async src="${location.origin}/t.js" data-key="${biz.tagKey}"></script>`;
  if (!config.data) return <Loading error={config.error} />;
  return (
    <div className="stack">
      {said && <p role="alert" className="note bad">{said}</p>}
      <div className="card stack">
        <div className="row between"><h2>Website tag</h2><span className={`tag ${biz.tagSeenAt ? "blue" : "orange"}`}>{biz.tagSeenAt ? `Counting since ${day(biz.tagSeenAt)}` : "Not seen yet"}</span></div>
        <p>Counts visits and taps on your website. It sets no cookies and works with any website builder. Paste this line just before {"</head>"}, or in your builder's "custom code" box.</p>
        <code>{tag}</code>
        <div className="row"><button className="btn main" onClick={() => run("copy", async () => { await navigator.clipboard.writeText(tag); say("Copied."); })}>Copy the line</button><button className="btn" onClick={() => void reload()}>Check again</button></div>
        {!biz.website && <p className="note">Add your website address under Facts first. Visits only count from that address.</p>}
        {alert}
      </div>
      <OAuth biz={biz} reload={reload} provider="google" name="Google" gives="Reviews, calls, direction requests and searches. Posts what you approve." ready={config.data.google}
        waiting="Not available yet. Google has to approve MarketingOS first. Until then, you can paste reviews in and post by hand." />
      <OAuth biz={biz} reload={reload} provider="meta" name="Facebook and Instagram" gives="Posts what you approve to your page and Instagram." ready={config.data.meta}
        waiting="Not available yet. Meta has to approve MarketingOS first. Until then, copy your approved posts across." />
      <Keyed biz={biz} reload={reload} provider="wordpress" name="WordPress" gives="Publishes new pages you approve." help="In WordPress, open Users, Profile, Application Passwords, and add one named MarketingOS."
        fields={[["site", "WordPress address", biz.website ?? ""], ["user", "User name", ""], ["password", "Application password", ""]]} />
      <Keyed biz={biz} reload={reload} provider="cloudflare" name="Cloudflare" gives="Shows traffic and threats stopped, if your site uses it." help="In Cloudflare, open My Profile, API Tokens, and create one with Zone Read and Analytics Read for this site only."
        fields={[["token", "API token", ""]]} />
      <p className="muted small">Saved sign-ins are encrypted. Only the owner can connect or disconnect.</p>
    </div>
  );
}

type Part = { biz: Biz; reload: () => Promise<void>; provider: string; name: string; gives: string };
const useConnection = ({ biz, reload, provider }: Part) => {
  const action = useAction();
  return { ...action, conn: biz.connections.find((c) => c.provider === provider), owner: biz.role === "owner",
    drop: () => action.run("drop", async () => { await call(`/businesses/${biz.id}/connections/${provider}`, "DELETE", {}); await reload(); }) };
};
const Head = ({ p, conn }: { p: Part; conn?: Biz["connections"][0] }) => (
  <><div className="row between"><h2>{p.name}</h2>{conn && <span className={`tag ${conn.status === "connected" ? "blue" : "orange"}`}>{{ connected: conn.label || "Connected", signed_out: "Signed out", choose: "One more step" }[conn.status]}</span>}</div><p>{p.gives}</p>
    {conn?.error && <p className="note bad">{conn.error}</p>}{conn?.status === "connected" && p.provider === "meta" && !conn.instagram && <p className="muted small">This page has no Instagram business account linked, so posts go to Facebook only.</p>}</>
);

function OAuth(p: Part & { ready: boolean; waiting: string }) {
  const { conn, owner, busy, alert, run, drop } = useConnection(p);
  const [choice, setChoice] = useState("");
  const options = conn?.choices ?? [];
  const picked = choice || options[0]?.id || "";
  return (
    <div className="card stack"><Head p={p} conn={conn} />
      {!p.ready && !conn && <p className="muted">{p.waiting}</p>}
      {conn?.status === "choose" && owner && <form className="stack" onSubmit={submit(() => run("choose", async () => { await call(`/businesses/${p.biz.id}/connections/${p.provider}`, "POST", { choice: picked }); await p.reload(); }))}>
        <Pick label={`Which one is ${p.biz.name}?`} value={picked} set={setChoice} options={options.map((o) => [o.id, [o.name, o.place].filter(Boolean).join(", ")])} /><div><button className="btn main" disabled={Boolean(busy)}>{busy ? "Connecting..." : "Use this one"}</button></div></form>}
      {alert}
      {owner && <div className="row">{p.ready && conn?.status !== "choose" && conn?.status !== "connected" && <a className="btn main" href={`/oauth/${p.provider}/connect/${p.biz.id}`}>{conn ? "Sign in again" : "Connect"}</a>}{conn && <button className="btn" disabled={Boolean(busy)} onClick={drop}>Disconnect</button>}</div>}
    </div>
  );
}

function Keyed(p: Part & { help: string; fields: [string, string, string][] }) {
  const { conn, owner, busy, alert, run, drop } = useConnection(p);
  const [open, setOpen] = useState(false);
  const [v, set] = useState<Record<string, string>>(() => Object.fromEntries(p.fields.map(([k, , d]) => [k, d])));
  return (
    <div className="card stack"><Head p={p} conn={conn} />
      {open && <form className="stack" onSubmit={submit(() => run("save", async () => { await call(`/businesses/${p.biz.id}/connections/${p.provider}`, "POST", v); setOpen(false); await p.reload(); }))}>
        <p className="muted">{p.help}</p>
        {p.fields.map(([k, label]) => <Field key={k} label={label} type={k === "token" || k === "password" ? "password" : "text"} autoComplete="off" value={v[k]!} set={(x) => set({ ...v, [k]: x })} required />)}
        {alert}<div className="row"><button className="btn main" disabled={Boolean(busy)}>{busy ? "Checking..." : "Connect"}</button><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button></div></form>}
      {!open && alert}
      {owner && !open && <div className="row"><button className="btn" onClick={() => setOpen(true)}>{conn ? "Change" : "Connect"}</button>{conn && <button className="btn" disabled={Boolean(busy)} onClick={drop}>Disconnect</button>}</div>}
    </div>
  );
}

function Agents({ biz, reload }: Screen) {
  const { busy, alert, run } = useAction();
  const say = useToast();
  return (
    <div className="stack">{alert}<div className="two">{biz.agents.map((a) => {
      const info = AGENTS[a.agent as AgentId];
      const options: [Level, string][] = [["ask", a.agent === "reporting" ? "On" : "Ask me first"], ...(info.easy && (biz.role === "owner" || a.level === "easy") ? [["easy", "Do easy jobs alone"] as [Level, string]] : []), ["off", "Paused"]];
      return (
        <div key={a.agent} className="card stack">
          <div className="tight"><h2>{info.name}</h2><p>{info.job}</p></div>
          <p className="small"><strong>Always asks you:</strong> {info.asks}<br />{info.easy && <><strong>Can do alone:</strong> {info.easy}</>}</p>
          {a.last_error && <p className="note">{a.last_error}</p>}
          <p className="muted small">{a.last_run_at ? `${when(a.last_run_at)}: ${a.last_result ?? "No result yet."}` : "Hasn't run yet."}{a.level !== "off" && ` Next: ${when(a.next_run_at)}.`}</p>
          {biz.role !== "staff" && <div className="row" style={{ alignItems: "end" }}>
            <div style={{ flex: 1 }}><Pick label={`How ${info.name} works`} hideLabel value={a.level} set={(level) => void run("level", async () => { await call(`/businesses/${biz.id}/agents/${a.agent}`, "PATCH", { level }); await reload(); })} options={options} /></div>
            <button className="btn" disabled={Boolean(busy) || a.level === "off"} onClick={() => run(a.agent, async () => { try { say((await call(`/businesses/${biz.id}/agents/${a.agent}/run`, "POST", {})).result); } finally { await reload(); } })}>{busy === a.agent ? "Working..." : "Run now"}</button></div>}
        </div>
      );
    })}</div></div>
  );
}

function Facts({ biz, reload, reloadMe }: Screen) {
  const [f, set] = useState<Record<string, string>>({ ...biz.facts });
  const [name, setName] = useState(biz.name);
  const [type, setType] = useState<BusinessType>(biz.type);
  const [site, setSite] = useState(biz.website ?? "");
  const { busy, alert, run } = useAction();
  const say = useToast();
  const locked = biz.role === "staff";
  return (
    <form className="stack" style={{ maxWidth: 680 }} onSubmit={submit(() => run("save", async () => {
      await call(`/businesses/${biz.id}`, "PATCH", { name, type, facts: Object.fromEntries(FACTS.map((x) => [x.key, f[x.key] ?? ""])), ...(site.trim() && site !== biz.website ? { website: site } : {}) });
      await Promise.all([reload(), reloadMe()]);
      say("Saved. New drafts use this. Anything already out stays as it is.");
    }))}>
      <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
        <Field label="Business name" value={name} set={setName} required max={80} />
        <Pick label="Type of business" value={type} set={setType} options={Object.entries(BUSINESS_TYPES).map(([k, v]) => [k as BusinessType, v.label])} />
        <Field label="Website" value={site} set={setSite} inputMode="url" max={300} />
        {FACTS.map((x) => <Field key={x.key} label={x.label} hint={x.hint} long={x.long} value={f[x.key] ?? ""} set={(v) => set({ ...f, [x.key]: v })} />)}
      </fieldset>
      {alert}{!locked && <div><button className="btn main" disabled={Boolean(busy)}>{busy ? "Saving..." : "Save facts"}</button></div>}
    </form>
  );
}

const CAN: [string, Role[]][] = [["See results and history", ["owner", "manager", "staff"]], ["Reply to customers", ["owner", "manager", "staff"]], ["Approve posts and pages", ["owner", "manager"]], ["Change facts and prices", ["owner", "manager"]], ["Connect accounts", ["owner"]], ["Invite people", ["owner"]], ["Close the account", ["owner"]]];

function People({ biz, me }: Screen) {
  const account = me.businesses.find((b) => b.id === biz.id)!.account_id;
  const { data, error, reload } = useLoad(`/accounts/${account}/people`);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"manager" | "staff">("manager");
  const { busy, alert, run } = useAction();
  const say = useToast();
  const owner = biz.role === "owner";
  if (!data) return <Loading error={error} />;
  const remove = (id: string) => run("remove", async () => { await call(`/accounts/${account}/people/${id}`, "DELETE", {}); await reload(); });
  return (
    <div className="two">
      <section className="stack"><div className="list">
        {data.people.map((p: any) => <div key={p.id} className="row between"><div><strong>{p.name || p.email}</strong>{p.name && <p className="muted small">{p.email}</p>}</div><div className="row"><span className="tag" style={{ textTransform: "capitalize" }}>{p.role}</span>{owner && p.role !== "owner" && <button className="btn" disabled={Boolean(busy)} onClick={() => remove(p.id)}>Remove</button>}</div></div>)}
        {data.invites.map((p: any) => <div key={p.id} className="row between"><div><strong>{p.email}</strong><p className="muted small">Invited as {p.role}. Joins by signing in with this email.</p></div>{owner && <button className="btn" disabled={Boolean(busy)} onClick={() => remove(p.id)}>Cancel</button>}</div>)}
      </div>
        {owner && <form className="card stack" onSubmit={submit(() => run("invite", async () => { const r = await call(`/accounts/${account}/invites`, "POST", { email, role }); setEmail(""); await reload(); say(r.sent ? "Invitation sent." : "Invited. Email isn't set up, so tell them to sign in with this address."); }))}>
          <h2>Invite someone</h2><Field label="Email" type="email" value={email} set={setEmail} required max={200} /><Pick label="Role" value={role} set={setRole} options={[["manager", "Manager"], ["staff", "Staff"]]} />{alert}<div><button className="btn main" disabled={Boolean(busy)}>Send invitation</button></div></form>}
      </section>
      <section className="stack"><h2>What each role can do</h2><p className="muted small">People see every business in this account.</p><div className="scroll"><table><thead><tr><th /><th>Owner</th><th>Manager</th><th>Staff</th></tr></thead><tbody>{CAN.map(([what, who]) => <tr key={what}><td>{what}</td>{(["owner", "manager", "staff"] as Role[]).map((r) => <td key={r}>{who.includes(r) ? "Yes" : "No"}</td>)}</tr>)}</tbody></table></div></section>
    </div>
  );
}

function Account({ biz, me, reloadMe }: Screen) {
  const account = me.accounts.find((a) => a.id === me.businesses.find((b) => b.id === biz.id)!.account_id)!;
  const [sure, setSure] = useState<"" | "close" | "remove">("");
  const [typed, setTyped] = useState("");
  const { busy, alert, run } = useAction();
  const owner = account.role === "owner";
  const closing = (close: boolean) => run("close", async () => { await call(`/accounts/${account.id}/closing`, "POST", { close }); setSure(""); await reloadMe(); });
  return (
    <div className="stack" style={{ maxWidth: 680 }}>{alert}
      {account.closes_at && <div className="note stack"><p><strong>Closing on {day(account.closes_at)}.</strong> Nothing new is written or posted. Your published pages stay up.</p>{owner && <div><button className="btn main" disabled={Boolean(busy)} onClick={() => closing(false)}>Keep my account</button></div>}</div>}
      <div className="card tight"><h2>You pay nothing right now</h2><p>There is no fee and no card on file. If that ever changes, we tell you first and you decide. This account has {many(me.businesses.filter((b) => b.account_id === account.id).length, "business", "businesses")}.</p></div>
      <div className="card stack"><h2>Emails to you</h2><label className="check"><input type="checkbox" checked={me.checkin} disabled={Boolean(busy)} onChange={(e) => { const on = e.target.checked; void run("mail", async () => { await call("/me", "PATCH", { checkin: on }); await reloadMe(); }); }} /><span>Email me when a customer writes, and around 8 AM when a draft is waiting</span></label></div>
      {owner && <div className="card stack"><div className="tight"><h2>Your data</h2><p>Everything we hold for you, in one file. Saved sign-ins aren't included.</p></div><div><a className="btn" href={`/api/accounts/${account.id}/export`}>Get a copy</a></div></div>}
      {owner && !account.closes_at && <div className="card stack"><h2>Remove or close</h2>
        {sure === "" && <div className="row"><button className="btn" onClick={() => setSure("remove")}>Remove {biz.name}</button><button className="btn" onClick={() => setSure("close")}>Close my account</button></div>}
        {sure === "close" && <><p>The agents stop today, for every business. Your pages, posts and replies stay where they are. Your data is deleted in 30 days, and you can change your mind until then.</p><div className="row"><button className="btn" disabled={Boolean(busy)} onClick={() => closing(true)}>Close it</button><button className="btn main" onClick={() => setSure("")}>Keep my account</button></div></>}
        {sure === "remove" && <form className="stack" onSubmit={submit(() => run("remove", async () => { await call(`/businesses/${biz.id}`, "DELETE", { name: typed }); await reloadMe(); go("/app"); }))}><p>This deletes its facts, drafts, customers and numbers right away. It can't be undone.</p><Field label={`Type "${biz.name}" to remove it`} value={typed} set={setTyped} required /><div className="row"><button className="btn" disabled={Boolean(busy) || typed !== biz.name}>Remove it</button><button type="button" className="btn main" onClick={() => setSure("")}>Keep it</button></div></form>}
      </div>}
      <div className="row"><button className="btn" onClick={() => run("out", async () => { await call("/auth/logout", "POST", {}); go("/"); })}>Log out</button><span className="muted small">{me.email}</span>{me.admin && <Link to="/admin">Admin</Link>}</div>
    </div>
  );
}
