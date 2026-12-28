import { useState } from "react";
import { call, day, go, Link, Loading, many, Pick, useAction, useLoad } from "../lib";
import { Findings } from "./Site";
import { type Screen, Subs, Title } from "./Owner";

const SUBS = [["results", "Results"], ["pages", "Pages"], ["health", "Site check"]] as const;
const change = (now: number, before: number | null) =>
  before === null ? "Not enough history yet" : now === before ? "Same as before" : `${Math.abs(now - before).toLocaleString()} ${now > before ? "more" : "fewer"} than the period before`;
const date = (d?: string) => (d ? day(Date.parse(`${d}T12:00`)) : "");
const NAMES: Record<string, string> = { CALL_CLICKS: "Calls", BUSINESS_DIRECTION_REQUESTS: "Direction requests", WEBSITE_CLICKS: "Website visits", visitors: "Visitors, bots included", requests: "Requests", cached: "Served from cache", threats: "Threats stopped" };

export function Insights({ biz, sub }: Screen) {
  const now = SUBS.some(([k]) => k === sub) ? sub : "results";
  const [days, setDays] = useState<"7" | "28" | "90">("28");
  const { data, error, reload } = useLoad(`/businesses/${biz.id}/insights?days=${days}`);
  const { busy, alert, run } = useAction();
  if (!data) return <><Title>Insights</Title><main className="wrap"><Subs tab="insights" now={now} items={SUBS} businessId={biz.id} /><Loading error={error} /></main></>;
  const { site, google, cloudflare, check } = data;
  const weak = site.pages.filter((p: any) => p.verdict === "Improve").length;
  const title = now === "health" ? (check ? (check.findings.length ? `Website health: ${check.score} of 100` : "Website health: 100 of 100") : "Not checked yet")
    : !data.tagSeenAt ? "Counting starts with the tag"
    : now === "pages" ? (weak ? `${many(weak, "page")} need${weak === 1 ? "s" : ""} work` : "No page needs work right now")
    : `${many(site.taps, "tap")} from ${many(site.visits, "visit")}`;
  const most = Math.max(1, ...site.tapTypes.map((t: any) => t.n));
  const peak = Math.max(1, ...site.byDay.map((d: any) => d.visits));
  return (
    <>
      <Title sub={now === "health" ? (!check ? "This check needs only the web address." : data.scoreBefore === null || data.scoreBefore === check.score ? `${many(check.findings.length, "thing")} to fix. Checked every week.` : `It was ${data.scoreBefore} last time. ${many(check.findings.length, "thing")} to fix.`) : `Your website, for the last ${days} days.`}>{title}</Title>
      <main className="wrap">
        <Subs tab="insights" now={now} items={SUBS} businessId={biz.id} />
        {now !== "health" && <div style={{ maxWidth: 220, marginBottom: 20 }}><Pick label="Period" hideLabel value={days} set={setDays} options={[["7", "Last 7 days"], ["28", "Last 28 days"], ["90", "Last 90 days"]]} /></div>}
        {now !== "health" && !data.tagSeenAt && <div className="card pale stack" style={{ marginBottom: 24 }}><p>We can't see visits yet. Add one line to your website, and counting starts that day.</p><div><button className="btn main" onClick={() => go(`/app/settings/connections?business=${biz.id}`)}>Get the tag</button></div></div>}

        {now === "results" && <div className="stack" style={{ gap: 32 }}>
          {data.tagSeenAt && <>
            <div className="stats">
              <div className="card stat"><b>{site.visits.toLocaleString()}</b>visits<p className="muted small">{change(site.visits, site.previous.visits || null)}</p></div>
              <div className="card stat"><b>{site.taps.toLocaleString()}</b>taps<p className="muted small">{change(site.taps, site.previous.visits ? site.previous.taps : null)}</p></div>
              <div className="card stat"><b>{site.visits ? Math.round((site.taps / site.visits) * 100) : 0}</b>taps for every 100 visits</div>
            </div>
            <div className="two">
              <section className="stack"><h2>Which buttons they tap</h2>{site.tapTypes.map((t: any) => <div key={t.type} className="bar"><span>{t.label}</span><i style={{ width: `${(t.n / most) * 100}%` }} /><span>{t.n.toLocaleString()}</span></div>)}<p className="muted small">A tap shows interest. Finished bookings and orders happen in your booking system.</p></section>
              <section className="stack"><h2>Where visitors come from</h2><Table heads={["Source", "Visits", "Taps"]} rows={site.sources.map((s: any) => [s.source, s.visits, s.taps])} /></section>
            </div>
            <section className="stack"><h2>Visits by day</h2>
              <div className="days" role="img" aria-label={`Visits by day. The busiest day had ${peak}.`}>{site.byDay.map((d: any) => <i key={d.day} title={`${date(d.day)}: ${d.visits} visits, ${d.taps} taps`} style={{ height: `${(d.visits / peak) * 100}%` }} />)}</div>
              <div className="row between muted small"><span>{date(site.byDay[0]?.day)}</span><span>Busiest: {many(peak, "visit")}</span><span>{date(site.byDay.at(-1)?.day)}</span></div></section>
          </>}
          <Outside title="From your Google profile" data={google} missing="Connect Google to see calls and direction requests." biz={biz.id} order={["CALL_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "WEBSITE_CLICKS"]} span="28 days" />
          <Outside title="From Cloudflare" data={cloudflare} missing="If your site uses Cloudflare, connect it to see its traffic." biz={biz.id} order={["visitors", "requests", "cached", "threats"]} span="14 days" />
        </div>}

        {now === "pages" && data.tagSeenAt && <section className="stack">
          <p className="muted">Pages that need work come first. We wait for 20 visits before judging a page.</p>
          <Table heads={["Page", "Visits", "Taps", "What to do"]} rows={site.pages.map((p: any) => [p.path === "/" ? "Homepage" : p.path, p.visits, p.taps, <span key="v" className={`tag ${p.verdict === "Improve" ? "orange" : p.verdict === "Do more" ? "blue" : ""}`}>{p.verdict}</span>])} />
        </section>}

        {now === "health" && <div className="stack" style={{ gap: 24, maxWidth: 760 }}>
          {alert}
          {biz.website && biz.role !== "staff" && <div><button className="btn" disabled={Boolean(busy)} onClick={() => run("check", async () => { try { await call(`/businesses/${biz.id}/agents/seo/run`, "POST", {}); } finally { await reload(); } })}>{busy ? "Checking. This can take a minute." : "Check it again now"}</button></div>}
          {!biz.website && <p className="card pale">Add your website under <Link to={`/app/settings/facts?business=${biz.id}`}>Settings, Facts</Link>, and we'll check it every week.</p>}
          {check && <><Findings check={check} />{check.good.length > 0 && <section className="tight"><h3>Already good</h3><p className="muted">{check.good.join(". ")}.</p></section>}<p className="muted small">The score is ours, not Google's: the share of our checks that passed, with the most important ones counting more.</p><p className="muted small">Checked {new Date(check.checked_at).toLocaleString()}, {many(check.pages.length, "page")}.</p></>}
        </div>}
      </main>
    </>
  );
}

function Outside({ title, data, missing, biz, order, span }: { title: string; data: any; missing: string; biz: string; order: string[]; span: string }) {
  return (
    <section className="stack"><h2>{title}</h2>
      {!data ? <p className="muted">{missing} <Link to={`/app/settings/connections?business=${biz}`}>Open connections</Link></p> : <>
        <div className="stats">{order.filter((k) => data.metrics[k]).map((k) => <div key={k} className="card stat"><b>{data.metrics[k].now.toLocaleString()}</b>{NAMES[k]}<p className="muted small">{change(data.metrics[k].now, data.metrics[k].before)}</p></div>)}</div>
        <p className="muted small">{span} up to {date(data.until)}, the newest day we have.</p></>}
    </section>
  );
}

export const Table = ({ heads, rows }: { heads: string[]; rows: any[][] }) => rows.length ? (
  <div className="scroll"><table><thead><tr>{heads.map((h, i) => <th key={h} className={i && typeof rows[0]![i] === "number" ? "n" : ""}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, y) => <tr key={y}>{r.map((v, i) => <td key={i} className={i && typeof v === "number" ? "n" : ""}>{typeof v === "number" ? v.toLocaleString() : v}</td>)}</tr>)}</tbody></table></div>
) : <p className="muted">Nothing yet.</p>;
