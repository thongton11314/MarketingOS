import { useState } from "react";
import { call, go, Link, Loading, many, useAction, useLoad, useToast, when } from "../lib";
import { DraftCard, type DraftView } from "./Draft";
import { type Biz, type Me, Subs, Title } from "./Owner";

const SUBS = [["approve", "Needs your OK"], ["history", "History"]] as const;

export function Today({ me, biz, businessId, sub }: { me: Me; biz: Biz | null; businessId: string | null; sub: string }) {
  const view = sub === "history" ? "history" : "approve";
  const drafts = useLoad<DraftView[]>(`/drafts?view=${view}${businessId ? `&business=${businessId}` : ""}`);
  const list = drafts.data;
  const roleOf = (id: string) => me.businesses.find((b) => b.id === id)?.role;
  const closing = me.accounts.find((a) => a.closes_at);
  return (
    <>
      <Title sub={view === "history" ? "Who approved it, where it went, and a way back." : "A few minutes a day: read, approve, done."}>
        {view === "history" ? "Everything that was decided" : !list ? "Today" : list.length ? `${many(list.length, "draft")} need${list.length === 1 ? "s" : ""} your OK` : "You're all caught up"}
      </Title>
      <main className="wrap">
        <Subs tab="today" now={view} items={SUBS} businessId={businessId} />
        {closing && <p className="note" style={{ marginBottom: 16 }}>This account closes on {new Date(closing.closes_at!).toLocaleDateString()}. The agents have stopped. You can keep it under Settings, Account.</p>}
        {!list ? <Loading error={drafts.error} /> : view === "history" ? <History list={list} showBusiness={!businessId} roleOf={roleOf} changed={drafts.reload} /> : (
          <div className={biz ? "two drafts" : "stack"}>
            <section className="stack" aria-label="Drafts">
              {list.map((d) => <DraftCard key={d.id} d={d} showBusiness={!businessId} changed={drafts.reload} may={roleOf(d.businessId) !== "staff" || d.kind === "lead_reply"} />)}
              {!list.length && <p className="card pale">Nothing is waiting. New drafts show up here, and nothing goes public until you approve it.</p>}
            </section>
            {biz && <Next biz={biz} open={list.length} changed={drafts.reload} />}
          </div>
        )}
      </main>
    </>
  );
}

/** What would help most now, worked out from what's missing. */
function Next({ biz, open, changed }: { biz: Biz; open: number; changed: () => Promise<void> }) {
  const { busy, alert, run } = useAction();
  const say = useToast();
  const s = `?business=${biz.id}`;
  const has = (p: string) => biz.connections.some((c) => c.provider === p && c.status === "connected");
  const broken = biz.connections.filter((c) => c.status === "signed_out");
  const owner = biz.role === "owner";
  const steps = [
    ...broken.map((c) => ({ t: `${c.error ?? "A connection stopped working."}`, w: "Nothing can go out there until it's fixed.", to: `/app/settings/connections${s}`, l: "Fix it" })),
    !biz.facts.services && { t: "Add your services and prices", w: "The agents never guess a price, so drafts stay vague without them.", to: `/app/settings/facts${s}`, l: "Add them" },
    biz.website && !biz.tagSeenAt && { t: "Add the website tag", w: "It counts visits and taps from the day it's added.", to: `/app/settings/connections${s}`, l: "Get the tag" },
    owner && !has("google") && { t: "Connect Google", w: "Brings in reviews, calls and searches, and posts what you approve.", to: `/app/settings/connections${s}`, l: "Connect" },
    !biz.facts.address && { t: "Add your address", w: "The law asks for it on every customer email.", to: `/app/settings/facts${s}`, l: "Add it" },
  ].filter((x) => !!x).slice(0, 3);
  const problems = biz.agents.filter((a) => a.last_error);
  return (
    <aside className="stack">
      {biz.role !== "staff" && <div className="card stack">
        <div className="tight"><h2>Want something now?</h2><p className="muted">The agents work on their own schedule. You can also ask.</p></div>
        {alert}
        <button className="btn" disabled={Boolean(busy) || open > 8} onClick={() => run("write", async () => { say((await call(`/businesses/${biz.id}/agents/content/run`, "POST", {})).result); await changed(); })}>{busy ? "Writing. This can take a minute." : "Write a post"}</button>
      </div>}
      {biz.role !== "staff" && steps.length > 0 && <div className="card"><h2>What to do next</h2><div className="list">{steps.map((x) => (
        <div key={x.t} className="row between" style={{ flexWrap: "nowrap" }}><div><strong>{x.t}</strong><p className="muted small">{x.w}</p></div><button className="btn" style={{ flex: "none" }} onClick={() => go(x.to)}>{x.l}</button></div>
      ))}</div></div>}
      {problems.length > 0 && <div className="card stack"><h2>Something needs a look</h2>{problems.map((p) => <p key={p.agent} className="note"><strong style={{ textTransform: "capitalize" }}>{p.agent}:</strong> {p.last_error}</p>)}<Link to={`/app/settings/agents${s}`}>See the agents</Link></div>}
    </aside>
  );
}

const SAID: Record<string, string> = { published: "Out", sending: "Sending", rejected: "Rejected", undone: "Taken back" };

function History({ list, showBusiness, roleOf, changed }: { list: DraftView[]; showBusiness: boolean; roleOf: (id: string) => string | undefined; changed: () => Promise<void> }) {
  const [open, setOpen] = useState("");
  const { busy, alert, run } = useAction();
  const say = useToast();
  if (!list.length) return <p className="card pale">Nothing yet. Everything you approve or reject is kept here.</p>;
  return (
    <div className="stack">{alert}<div className="list">{list.map((d) => (
      <div key={d.id} className="tight">
        <div className="row between">
          <div><strong>{d.title}</strong><p className="muted small">{showBusiness ? `${d.business}. ` : ""}{d.decidedAt ? when(d.decidedAt) : ""}{d.decidedBy ? `, ${d.decidedBy}` : ""}</p></div>
          <div className="row">
            <span className={`tag ${d.status === "published" ? "blue" : ""}`}>{SAID[d.status]}</span>
            {d.link && <a href={d.link} target="_blank" rel="noreferrer">Open</a>}
            <button className="btn" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? "" : d.id)}>{open === d.id ? "Hide" : "Read"}</button>
            {d.canUndo && roleOf(d.businessId) !== "staff" && <button className="btn" disabled={Boolean(busy)} onClick={() => run("undo", async () => { const r = await call(`/drafts/${d.id}/undo`, "POST", {}); await changed(); say(r.left || "Taken back."); })}>Undo</button>}
          </div>
        </div>
        {d.went && d.status === "published" && !d.error && <p className="muted small">On {d.went}.</p>}
        {d.since && <p className="small"><strong>Since then:</strong> {many(d.since.visits, "visit")} and {many(d.since.taps, "tap")} on this page.</p>}
        {d.error && <p className="note">{d.error}</p>}
        {open === d.id && Object.entries(d.body).filter(([, v]) => v).map(([k, v]) => <p key={k} className="draft pre">{v}</p>)}
      </div>
    ))}</div></div>
  );
}
