import { useState } from "react";
import { BUSINESS_TYPES, type BusinessType, FACTS, TAP_LABELS } from "../../shared/catalog";
import { call, Field, go, Loading, Logo, Pick, submit, useAction, useLoad } from "../lib";
import type { Biz, Me } from "./Owner";
import { typedSite } from "./Site";

const TYPES = Object.entries(BUSINESS_TYPES).map(([k, v]) => [k as BusinessType, v.label] as [BusinessType, string]);

export function Setup({ me, reloadMe }: { me: Me; reloadMe: () => Promise<void> }) {
  const [id, setId] = useState("");
  return (
    <div className="narrow stack" style={{ maxWidth: 620 }}>
      <div className="row between"><Logo to="/app" />{me.businesses.length > 0 && <button className="btn" onClick={() => go("/app")}>Back</button>}</div>
      {id ? <Confirm id={id} reloadMe={reloadMe} /> : <Add done={setId} />}
    </div>
  );
}

function Add({ done }: { done: (id: string) => void }) {
  const [website, setWebsite] = useState(typedSite.get());
  const [noSite, setNoSite] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<BusinessType>(typedSite.type() || "salon");
  const { busy, alert, run } = useAction();
  const add = () => run("add", async () => {
    const r = await call("/businesses", "POST", { website: noSite ? "" : website, name, type, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    typedSite.clear();
    done(r.id);
  });
  return (
    <form className="stack" onSubmit={submit(add)}>
      <div className="tight"><h1>Which business is this for?</h1><p className="muted">We read the public pages, so you don't have to type everything in.</p></div>
      {!noSite && <Field label="Website address" value={website} set={setWebsite} inputMode="url" placeholder="mybusiness.com" required max={300} />}
      {noSite && <Field label="Business name" value={name} set={setName} required max={80} />}
      <Pick label="Type of business" value={type} set={setType} options={TYPES} />
      {alert}
      <button className="btn main big" disabled={Boolean(busy)}>{busy ? "Reading. This can take a minute." : "Continue"}</button>
      <button type="button" className="btn plain" onClick={() => setNoSite(!noSite)}>{noSite ? "I have a website" : "I don't have a website"}</button>
    </form>
  );
}

function Confirm({ id, reloadMe }: { id: string; reloadMe: () => Promise<void> }) {
  const biz = useLoad<Biz>(`/businesses/${id}`);
  const config = useLoad("/config");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [name, setName] = useState<string>();
  const { busy, alert, run } = useAction();
  const b = biz.data;
  if (!b || !config.data) return <Loading error={biz.error ?? config.error} />;
  const finish = () => run("save", async () => {
    await call(`/businesses/${id}`, "PATCH", { facts: edits, name: name ?? b.name });
    // The first draft is a nice start, not a reason to get stuck here.
    if (config.data.writing) await call(`/businesses/${id}/agents/content/run`, "POST", {}).catch(() => {});
    await reloadMe();
    go(`/app/today?business=${id}`);
  });
  const show = FACTS.filter((f) => ["services", "hours", "phone", "address", "booking_url", "offers"].includes(f.key));
  return (
    <form className="stack" onSubmit={submit(finish)}>
      <div className="tight"><h1>Is this right?</h1><p className="muted">The agents use only these facts, and never make up a price. Fix anything that's wrong, or leave it empty for now.</p></div>
      <Field label="Business name" value={name ?? b.name} set={setName} required max={80} />
      {show.map((f) => <Field key={f.key} label={f.label} hint={f.hint} long={f.long} value={edits[f.key] ?? b.facts[f.key] ?? ""} set={(v) => setEdits({ ...edits, [f.key]: v })} />)}
      <p className="muted">On your website, we'll look first for: {BUSINESS_TYPES[b.type].taps.map((t) => TAP_LABELS[t]).join(", ")}.</p>
      {alert}
      <button className="btn main big" disabled={Boolean(busy)}>{busy ? (config.data.writing ? "Writing your first draft. About a minute." : "Saving...") : "Yes, that's right"}</button>
      <p className="muted small">All six agents start in "ask me first". Nothing is published until you approve it.</p>
    </form>
  );
}
