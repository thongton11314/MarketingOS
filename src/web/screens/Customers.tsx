import { useState } from "react";
import { call, day, Field, go, Loading, many, submit, useAction, useLoad, useToast, when } from "../lib";
import { type Screen, Subs, Title } from "./Owner";

const SUBS = [["inbox", "Messages"], ["contacts", "Contacts and emails"]] as const;
const STATE: Record<string, string> = { new: "New", drafted: "Reply drafted", replied: "Answered", closed: "Closed" };

export function Customers({ biz, sub }: Screen) {
  const now = sub === "contacts" ? "contacts" : "inbox";
  const { data, error, reload } = useLoad(`/businesses/${biz.id}/customers`);
  const waiting = data?.leads.filter((l: any) => l.status === "new" || l.status === "drafted").length ?? 0;
  const say = useToast();
  const { busy, alert, run } = useAction();
  const form = `${location.origin}/f/${biz.tagKey}`;
  return (
    <>
      <Title sub={now === "inbox" ? "Read the draft, change it if you like, then send." : "The agents check this before every email."}>
        {!data ? "Customers" : now === "inbox" ? (waiting ? `${waiting === 1 ? "1 person is" : `${waiting} people are`} waiting for a reply` : "Everyone has a reply") : `${many(data.totals.yes, "person", "people")} said yes to emails`}
      </Title>
      <main className="wrap">
        <Subs tab="customers" now={now} items={SUBS} businessId={biz.id} />
        {!data ? <Loading error={error} /> : now === "inbox" ? <div className="two">
          <section className="list">{data.leads.length ? data.leads.map((l: any) => (
            <div key={l.id} className="tight"><div className="row between"><strong>{l.name}</strong><span className="muted small">{l.source}, {when(l.created_at)}</span></div>
              <p className="quote pre">{l.message}</p>
              <div className="row"><span className={`tag ${l.status === "new" || l.status === "drafted" ? "orange" : ""}`}>{STATE[l.status]}</span>{l.draft_id && <button className="btn" onClick={() => go(`/app/today?business=${biz.id}`)}>Read the reply</button>}</div></div>
          )) : <p className="muted">No messages yet.</p>}</section>
          <aside className="stack">
            <div className="card stack"><div className="tight"><h2>Your contact form</h2><p className="muted">Link to it from your website, Instagram or Google profile. Messages land here.</p></div><code>{form}</code>
              <div className="row"><button className="btn" onClick={() => run("copy", async () => { await navigator.clipboard.writeText(form); say("Copied."); })}>Copy the link</button><a className="btn" href={form} target="_blank" rel="noreferrer">Open it</a></div>{alert}</div>
            <AddLead biz={biz.id} done={reload} />
          </aside>
        </div> : <div className="two">
          <section className="stack">
            <div className="card pale stack"><div className="tight"><h2>Bring customers back</h2><p>{data.totals.due ? `${data.totals.due === 1 ? "1 person" : `${data.totals.due} people`} said yes and last came in over four weeks ago.` : "Nobody is due for a come-back email right now."}</p></div>
              {data.totals.due > 0 && biz.role !== "staff" && <div><button className="btn main" disabled={Boolean(busy)} onClick={() => run("mail", async () => { say((await call(`/businesses/${biz.id}/agents/campaigns/run`, "POST", {})).result); go(`/app/today?business=${biz.id}`); })}>{busy ? "Writing..." : "Draft an email"}</button></div>}{alert}</div>
            <div className="list">{data.contacts.length ? data.contacts.map((p: any) => (
              <div key={p.id} className="row between"><div><strong>{p.name}</strong><p className="muted small">{p.email}{p.last_visit_at ? `, last visit ${day(p.last_visit_at)}` : ""}</p></div>
                <div className="row">{(!p.last_visit_at || Date.now() - p.last_visit_at > 86_400_000) && <button className="btn plain" disabled={Boolean(busy)} aria-label={`${p.name} came in today`} onClick={() => run("visit", async () => { await call(`/businesses/${biz.id}/contacts/${p.id}/visit`, "POST", {}); await reload(); })}>Came in today</button>}<span className={`tag ${p.consent ? "blue" : ""}`} title={p.consent_source ?? ""}>{p.consent ? `Yes, ${p.consent_source.toLowerCase()}` : "No emails"}</span></div></div>
            )) : <p className="muted">No contacts yet. People who tick the offers box on your contact form are added by themselves.</p>}</div>
          </section>
          <aside className="stack"><AddContact biz={biz.id} done={reload} />
            <div className="card tight"><h2>The rules every agent follows</h2><p>Emails go only to people who said yes. Every email has your address and an unsubscribe link that works in one tap. When someone leaves, only they can say yes again. We keep a record of each yes and no.</p></div></aside>
        </div>}
      </main>
    </>
  );
}

function AddLead({ biz, done }: { biz: string; done: () => Promise<void> }) {
  const [f, set] = useState({ name: "", email: "", message: "" });
  const { busy, alert, run } = useAction();
  return (
    <form className="card stack" onSubmit={submit(() => run("add", async () => { try { await call(`/businesses/${biz}/leads`, "POST", f); set({ name: "", email: "", message: "" }); } finally { await done(); } }))}>
      <div className="tight"><h2>Add a message yourself</h2><p className="muted">From a call, a text or your own inbox.</p></div>
      <Field label="Name" value={f.name} set={(name) => set({ ...f, name })} required max={80} />
      <Field label="Email" type="email" value={f.email} set={(email) => set({ ...f, email })} required max={200} />
      <Field label="What they asked" long value={f.message} set={(message) => set({ ...f, message })} required max={2000} />
      {alert}<button className="btn" disabled={Boolean(busy)}>{busy ? "Writing a reply..." : "Draft a reply"}</button>
    </form>
  );
}

function AddContact({ biz, done }: { biz: string; done: () => Promise<void> }) {
  const empty = { name: "", email: "", lastVisit: "", consent: false, source: "" };
  const [f, set] = useState(empty);
  const { busy, alert, run } = useAction();
  return (
    <form className="card stack" onSubmit={submit(() => run("add", async () => { await call(`/businesses/${biz}/contacts`, "POST", f); set(empty); await done(); }))}>
      <div className="tight"><h2>Add or change a contact</h2><p className="muted">Use the same email to update someone.</p></div>
      <Field label="Name" value={f.name} set={(name) => set({ ...f, name })} required max={80} />
      <Field label="Email" type="email" value={f.email} set={(email) => set({ ...f, email })} required max={200} />
      <Field label="Last visit" hint="Optional" type="date" value={f.lastVisit} set={(lastVisit) => set({ ...f, lastVisit })} />
      <label className="check"><input type="checkbox" checked={f.consent} onChange={(e) => set({ ...f, consent: e.target.checked })} /><span>They told me they want offers by email</span></label>
      {f.consent && <Field label="How did they say yes?" hint="Such as: signed the card at the desk" value={f.source} set={(source) => set({ ...f, source })} required max={100} />}
      {alert}<button className="btn" disabled={Boolean(busy)}>Save contact</button>
    </form>
  );
}
