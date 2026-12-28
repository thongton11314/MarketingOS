import { useState } from "react";
import { AGENTS, type AgentId } from "../../shared/catalog";
import { call, day, dollars, Field, Link, Loading, Logo, many, submit, useAction, useLoad, useToast, when } from "../lib";
import { Table } from "./Insights";
import { Title } from "./Owner";

export function Admin() {
  const { data, error, reload } = useLoad("/admin");
  const { busy, alert, run } = useAction();
  const [sure, setSure] = useState(false);
  const say = useToast();
  if (!data) return <div className="narrow stack"><Logo /><Loading error={error} /><Link to="/app">Back to your businesses</Link></div>;
  const change = (body: unknown) => run("save", async () => { await call("/admin", "PATCH", body); await reload(); say("Saved."); });
  const used = data.limit ? Math.round(data.cost / (data.limit * 10_000) * 100) : 100;
  return (
    <>
      <div className="top"><div className="wrap row between" style={{ paddingBottom: 0 }}><Logo to="/app" /><Link to="/app" className="btn">Back to your businesses</Link></div></div>
      <Title sub="Every client account, and what it costs you to run. Only you see this.">{data.stopped ? "Every agent is stopped" : data.problems.length ? `${many(data.problems.length, "problem")} this week` : "Everything is running"}</Title>
      <main className="wrap stack" style={{ paddingTop: 28, gap: 32 }}>
        {alert}
        <div className="stats">
          <div className="card stat"><b>{data.accounts.length}</b>{data.accounts.length === 1 ? "account" : "accounts"}</div>
          <div className="card stat"><b>{data.accounts.reduce((n: number, a: any) => n + a.sites, 0)}</b>businesses</div>
          <div className="card stat"><b>{dollars(data.cost)}</b>writing cost this month<p className="muted small">{used}% of your limit</p></div>
        </div>
        <div className="two">
          <Limits key={`${data.limit}:${data.businessLimit}`} data={data} change={change} busy={Boolean(busy)} />
          <div className="card stack"><div className="tight"><h2>Emergency stop</h2><p>{data.stopped ? "Nothing is being written or sent on a schedule. People can still approve drafts they already have." : "Stops every agent for every client. Use it if something goes out that shouldn't."}</p></div>
            <div className="row">{data.stopped ? <button className="btn main" disabled={Boolean(busy)} onClick={() => change({ stopped: false })}>Start them again</button>
              : sure ? <><button className="btn main" disabled={Boolean(busy)} onClick={() => { setSure(false); void change({ stopped: true }); }}>Yes, stop everything</button><button className="btn" onClick={() => setSure(false)}>Not now</button></>
              : <button className="btn" onClick={() => setSure(true)}>Stop all agents</button>}</div></div>
        </div>
        {data.problems.length > 0 && <section><h2>Needs a look</h2><div className="list">{data.problems.map((p: any) => <div key={p.id}><strong>{p.business ?? "The service"}</strong><p>{p.detail}</p><p className="muted small">{p.actor}, {when(p.created_at)}</p></div>)}</div></section>}
        <section className="stack"><h2>Client accounts</h2><Table heads={["Owner", "Businesses", "Waiting", "Cost this month", "Last seen"]} rows={data.accounts.map((a: any) => [a.owner ?? "No owner", a.sites, a.waiting, dollars(a.cost), a.closes_at ? `Closes ${day(a.closes_at)}` : a.seen ? when(a.seen) : "Never"])} /><p className="muted small">You see totals here, never their messages or customers.</p></section>
        <div className="two">
          <section className="stack"><h2>Where the cost goes</h2><Table heads={["Agent", "Requests", "Cost"]} rows={data.byAgent.map((x: any) => [AGENTS[x.agent as AgentId]?.name ?? (x.agent === "market" ? "AI answers and competitors" : "Setup"), x.n, dollars(x.cost)])} /><p className="muted small">Worked out from list prices. Your Anthropic bill is the exact number.</p></section>
          <section className="stack"><h2>Recent changes</h2>{data.events.length ? <div className="list">{data.events.map((e: any, i: number) => <div key={i}>{e.detail}<p className="muted small">{e.actor}, {when(e.created_at)}</p></div>)}</div> : <p className="muted">Nothing yet.</p>}</section>
        </div>
      </main>
    </>
  );
}

function Limits({ data, change, busy }: { data: any; change: (b: unknown) => void; busy: boolean }) {
  const [limit, setLimit] = useState(String(data.limit / 100));
  const [each, setEach] = useState(String(data.businessLimit / 100));
  const cents = (s: string) => (s.trim() ? Math.round(Number(s) * 100) : NaN);
  return (
    <form className="card stack" onSubmit={submit(() => change({ limit: cents(limit), businessLimit: cents(each) }))}>
      <div className="tight"><h2>Monthly spending limit</h2><p className="muted">The app is free, so you pay for the writing. At the limit, new drafts wait until next month. Approved work still goes out.</p></div>
      <Field label="Everyone together, in dollars" value={limit} set={setLimit} inputMode="numeric" required />
      <Field label="Each business, in dollars" value={each} set={setEach} inputMode="numeric" required />
      <div><button className="btn" disabled={busy}>Save limits</button></div>
    </form>
  );
}
