import { type ReactNode, useEffect, useState } from "react";
import { call, day, Field, go, Link, Loading, many, Pick, submit, useAction, useLoad } from "../lib";
import { Table } from "./Insights";
import { type Screen, Subs, Title } from "./Owner";

const SUBS = [["reviews", "Reviews"], ["searches", "Google searches"], ["ai", "AI answers"], ["nearby", "Competitors"]] as const;

export function Found(p: Screen) {
  if (p.sub === "searches") return <Searches {...p} />;
  if (p.sub === "ai") return <Answers {...p} />;
  if (p.sub === "nearby") return <Nearby {...p} />;
  return <Reviews {...p} />;
}

const Page = ({ biz, now, title, sub, children }: { biz: Screen["biz"]; now: string; title: ReactNode; sub: string; children: ReactNode }) => (
  <><Title sub={sub}>{title}</Title><main className="wrap"><Subs tab="found" now={now} items={SUBS} businessId={biz.id} />{children}</main></>
);
const connected = (biz: Screen["biz"]) => biz.connections.some((c) => c.provider === "google" && c.status === "connected");
const place = (n: number | null) => (n === null ? "Not shown" : (Math.round(n * 10) / 10).toString());

function Reviews({ biz }: Screen) {
  const { data, error } = useLoad<any[]>(`/businesses/${biz.id}/reviews`);
  const unanswered = data?.filter((r) => !r.reply).length ?? 0;
  return (
    <Page biz={biz} now="reviews" sub="The Reviews agent drafts a reply to each one."
      title={!data ? "Reviews" : !data.length ? "No reviews here yet" : unanswered ? `${many(unanswered, "review")} without an answer` : "Every review is answered"}>
      {!data ? <Loading error={error} /> : <div className="two">
        <section className="list">{data.length ? data.map((r) => (
          <div key={r.id} className="tight"><div className="row between"><strong>{r.author}</strong><span className="muted small">{many(r.rating, "star")}, {day(r.reviewed_at)}</span></div>
            {r.text && <p className="quote pre">{r.text}</p>}{r.reply ? <p className="draft pre">{r.reply}</p> : <span className="tag orange" style={{ justifySelf: "start" }}>No answer yet</span>}</div>
        )) : <p className="muted">{connected(biz) ? "Google hasn't sent any reviews yet. We look every day." : "Connect Google and they arrive by themselves, or paste one in."}</p>}</section>
        {biz.role !== "staff" && <Paste biz={biz.id} />}
      </div>}
    </Page>
  );
}

/** Weekly place in Google, best at the top. Weeks without data leave a gap. */
function Trend({ weeks, term }: { weeks: (number | null)[]; term: string }) {
  const known = weeks.filter((w) => w !== null);
  if (known.length < 2) return null;
  const [best, worst] = [Math.min(...known), Math.max(...known)];
  const dots = weeks.flatMap((w, i) => (w === null ? [] : [{ i, x: 4 + (i * 112) / 11, y: worst === best ? 16 : 5 + ((w - best) / (worst - best)) * 22 }]));
  const line = dots.map((d, n) => `${n && dots[n - 1]!.i === d.i - 1 ? "L" : "M"}${d.x} ${d.y}`).join("");
  return <svg className="trend" viewBox="0 0 120 32" role="img" aria-label={`${term}: average place ${place(known[0]!)} at first and ${place(known.at(-1)!)} in the newest week, over 12 weeks`}><path d={line} /><circle cx={dots.at(-1)!.x} cy={dots.at(-1)!.y} r="3.5" /></svg>;
}

function Searches({ biz }: Screen) {
  const market = useLoad(`/businesses/${biz.id}/market`);
  const nums = useLoad(`/businesses/${biz.id}/insights?days=28`);
  const [term, setTerm] = useState("");
  const { busy, alert, run } = useAction();
  const m = market.data;
  const list: any[] = m?.searches ?? [];
  const top = list.filter((s) => s.place !== null && s.place <= 10).length;
  const save = (terms: string[]) => run("save", async () => { await call(`/businesses/${biz.id}/searches`, "POST", { terms }); setTerm(""); await market.reload(); });
  return (
    <Page biz={biz} now="searches" sub="Your average place in Google over the last four weeks. 1 is the top."
      title={!list.length ? "Local searches" : !connected(biz) ? `Following ${many(list.length, "search", "searches")}` : `On the first page for ${top} of ${list.length}`}>
      {!m || !nums.data ? <Loading error={market.error ?? nums.error} /> : <div className="stack" style={{ gap: 32 }}>
        {!connected(biz) && <p className="card pale">Connect Google to see your place in these searches. <Link to={`/app/settings/connections?business=${biz.id}`}>Open connections</Link></p>}
        <div className="two">
          <section className="stack"><h2>Searches we follow</h2>
            {list.length ? <div className="list">{list.map((s) => (
              <div key={s.term} className="tight">
                <div className="row between"><strong>{s.term}</strong>{connected(biz) && <span className={`tag ${s.place === null ? "" : s.place <= 10 ? "blue" : "orange"}`}>{s.place === null ? "Not shown yet" : `Place ${place(s.place)}`}</span>}</div>
                {s.place !== null && <div className="row between"><p className="muted small">Before: {place(s.before)}. Shown {many(s.shown, "time")}, {many(s.clicks, "click")}.</p><Trend weeks={s.weeks} term={s.term} /></div>}
                {biz.role !== "staff" && <div><button className="btn plain" disabled={Boolean(busy)} onClick={() => save(list.filter((x) => x.term !== s.term).map((x) => x.term))} aria-label={`Stop following ${s.term}`}>Stop following</button></div>}
              </div>
            ))}</div> : <p className="muted">None yet. Save your address and services under Facts and we'll pick some, or add your own.</p>}
            <p className="muted small">Close versions count too, such as "best {list[0]?.term ?? "nail salon springfield"}". This is the normal results list. Google doesn't share your place on the map.</p></section>
          {biz.role !== "staff" && list.length < m.maxSearches && <form className="card stack" onSubmit={submit(() => save([...list.map((s) => s.term), term]))}>
            <div className="tight"><h2>Follow a search</h2><p className="muted">What would a customer type? Up to {m.maxSearches}.</p></div>
            <Field label="Search" value={term} set={setTerm} placeholder="gel nails springfield" required max={80} />{alert}<button className="btn" disabled={Boolean(busy)}>{busy ? "Getting the numbers..." : "Follow it"}</button></form>}
        </div>
        <section className="stack"><h2>Everything Google showed you for</h2>
          {nums.data.searches.length ? <Table heads={["Search", "Clicks", "Times shown", "Place", "Before"]} rows={nums.data.searches.map((s: any) => [s.term, s.clicks, s.impressions, Math.round(s.position * 10) / 10, s.previous_position === null ? "New" : place(s.previous_position)])} />
            : <p className="muted">{connected(biz) ? "Nothing yet. This needs your website to be in Google Search Console under the same Google sign-in. Numbers arrive about three days late." : "Shows up once Google is connected."}</p>}</section>
        <p className="muted">The agents read this list. When a search is close to the first page, the next page or post is written to help with it.</p>
      </div>}
    </Page>
  );
}

function Study({ biz, reload, label }: { biz: Screen["biz"]; reload: () => Promise<void>; label: string }) {
  const { busy, alert, run } = useAction();
  if (biz.role === "staff") return null;
  return <div className="stack"><div><button className="btn" disabled={Boolean(busy)} onClick={() => run("study", async () => { await call(`/businesses/${biz.id}/market/run`, "POST", {}); await reload(); })}>{busy ? "Asking and reading. This can take two minutes." : label}</button></div>{alert}</div>;
}
const soon = (m: any) => (m.searches.length ? "The first check runs by itself soon." : "Save your address and services under Facts, and this starts by itself.");

function Answers({ biz }: Screen) {
  const { data: m, error, reload } = useLoad(`/businesses/${biz.id}/market`);
  const nums = useLoad(`/businesses/${biz.id}/insights?days=28`);
  const named = m?.answers.filter((a: any) => a.named).length ?? 0;
  const ai = nums.data?.googleAi?.metrics;
  return (
    <Page biz={biz} now="ai" sub="People now ask an assistant who to go to. We ask too, once a month." title={!m?.answers.length ? "Do AI answers name you?" : `Named in ${named} of ${many(m.answers.length, "AI answer")}`}>
      {!m ? <Loading error={error} /> : <div className="stack" style={{ gap: 32 }}>
        <section className="stack"><h2>In Google's AI answers</h2>
          {ai?.shown ? <><div className="stats"><div className="card stat"><b>{ai.shown.now.toLocaleString()}</b>times your site was shown</div><div className="card stat"><b>{(ai.clicks?.now ?? 0).toLocaleString()}</b>clicks to your site</div></div><p className="muted small">From Google Search Console, for the last 28 days it has.</p></>
            : <p className="muted">{connected(biz) ? "Google hasn't counted any yet." : <>Connect Google to count them. <Link to={`/app/settings/connections?business=${biz.id}`}>Open connections</Link></>}</p>}</section>
        <section className="stack"><h2>What Claude says</h2>
          {m.answers.length ? <div className="list">{m.answers.map((a: any) => (
            <div key={a.term} className="tight">
              <div className="row between"><strong>{a.term}</strong><span className={`tag ${a.named ? "blue" : "orange"}`}>{a.named ? "Names you" : "Doesn't name you"}</span></div>
              <p className="muted small">Asked {day(a.created_at)}.{a.before !== null && ` The time before, it ${a.before ? "named you" : "didn't name you"}.`}</p>
              <details><summary>Read the answer</summary><p className="draft pre" style={{ margin: "8px 0" }}>{a.answer}</p>
                {a.sources.length > 0 && <p className="small">Pages it used: {a.sources.map((s: any, i: number) => <span key={s.url}>{i > 0 && ", "}<a href={s.url} target="_blank" rel="noreferrer nofollow">{s.title}</a></span>)}</p>}</details>
            </div>))}</div> : <p className="card pale">{soon(m)}</p>}
          <p className="muted small">One assistant, asked once, without saying who's asking. Answers change from day to day, and ChatGPT or Gemini may say something else.</p>
          {m.searches.length > 0 && <Study biz={biz} reload={reload} label={m.answers.length ? "Ask again now" : "Ask now"} />}</section>
        <section className="card tight"><h2>What helps</h2><p>There is no trick for this. Clear pages with real prices, a complete Google profile and recent reviews help people and assistants alike, and that's what the agents work on.</p></section>
      </div>}
    </Page>
  );
}

const COMPARE: [string, string][] = [["book", "Booking link"], ["call", "Tap-to-call phone"], ["mobile", "Fits a phone"], ["pages", "Pages for services"], ["details", "Details Google can read"]];

function Nearby({ biz }: Screen) {
  const { data: m, error, reload } = useLoad(`/businesses/${biz.id}/market`);
  const nums = useLoad(`/businesses/${biz.id}/insights?days=28`);
  const [stars, setStars] = useState<any>(null);
  const [site, setSite] = useState("");
  const { busy, alert, run } = useAction();
  const ids = m?.competitors.map((c: any) => c.id).join();
  useEffect(() => { if (m?.ratings && ids) call(`/businesses/${biz.id}/ratings`).then(setStars, () => {}); }, [m?.ratings, ids, biz.id]);
  const mine = nums.data?.check;
  const read = m?.competitors.filter((c: any) => c.result) ?? [];
  const better = mine ? read.filter((c: any) => c.result.score > mine.score) : [];
  const cols: any[] = [{ id: biz.id, name: "You", result: mine && { score: mine.score, pages: mine.pages, missing: mine.findings.map((f: any) => f.id) } }, ...(m?.competitors ?? [])];
  // Some checks only apply to businesses that take bookings, so those rows are left out for the rest.
  const rows = COMPARE.filter(([k]) => k !== "book" || biz.type === "salon" || biz.type === "health");
  const cell = (c: any, f: (r: any) => ReactNode) => (c.result ? f(c.result) : "Unknown");
  return (
    <Page biz={biz} now="nearby" sub="Their public websites, checked the same way as yours." title={!mine || !read.length ? "You and nearby competitors" : better.length === 1 ? `${better[0].name} has a healthier website` : better.length ? `${better.length} of ${read.length} have a healthier website` : read.some((c: any) => c.result.score === mine.score) ? "Nobody is ahead of you" : "Your website is the healthiest"}>
      {!m || !nums.data ? <Loading error={error ?? nums.error} /> : <div className="stack" style={{ gap: 32 }}>
        {m.competitors.length ? <>
          <div className="scroll"><table className="compare"><thead><tr><th><span className="sr">What we compare</span></th>{cols.map((c) => <th key={c.id}>{c.website ? <a href={c.website} target="_blank" rel="noreferrer nofollow">{c.name}</a> : c.name}</th>)}</tr></thead><tbody>
            <tr><td>Website health</td>{cols.map((c) => <td key={c.id}><strong>{cell(c, (r) => r.score)}</strong></td>)}</tr>
            {rows.map(([k, label]) => <tr key={k}><td>{label}</td>{cols.map((c) => <td key={c.id}>{cell(c, (r) => (r.missing.includes(k) ? <span className="tag orange">No</span> : "Yes"))}</td>)}</tr>)}
            {biz.role !== "staff" && <tr><td /><td />{m.competitors.map((c: any) => <td key={c.id}><button className="btn plain" disabled={Boolean(busy)} aria-label={`Remove ${c.name}`} onClick={() => run("drop", async () => { await call(`/businesses/${biz.id}/competitors/${c.id}`, "DELETE", {}); await reload(); })}>Remove</button></td>)}</tr>}
          </tbody></table></div>
          {m.competitors.some((c: any) => c.problem) && <p className="muted small">Unknown means their website couldn't be read.</p>}
          {stars && <section className="card stack"><h2>Star ratings</h2><div className="list">{cols.map((c) => <div key={c.id} className="row between"><strong>{c.name}</strong>{stars[c.id] ? <a href={stars[c.id].link} target="_blank" rel="noreferrer">{stars[c.id].rating} stars from {many(stars[c.id].count, "review")}</a> : <span className="muted">Not found</span>}</div>)}</div><p className="muted small">Google Maps. Google doesn't verify reviews, but it checks for fake ones and removes them.</p></section>}
        </> : <p className="card pale">{soon(m)} We find nearby businesses for you.</p>}
        <div className="two">
          {biz.role !== "staff" && m.competitors.length < m.maxCompetitors && <form className="card stack" onSubmit={submit(() => run("add", async () => { await call(`/businesses/${biz.id}/competitors`, "POST", { website: site }); setSite(""); await reload(); }))}>
            <div className="tight"><h2>Add one yourself</h2><p className="muted">Up to {m.maxCompetitors}. We only read their public pages.</p></div>
            <Field label="Their website" value={site} set={setSite} inputMode="url" placeholder="theirbusiness.com" required max={300} /><button className="btn" disabled={Boolean(busy)}>{busy === "add" ? "Reading their site..." : "Compare"}</button></form>}
          <section className="card tight"><h2>What the agents do with this</h2><p>When competitors have a page you don't, the Website SEO agent considers one for you, written from your own facts. It never mentions or copies them.</p></section>
        </div>
        {alert}
      </div>}
    </Page>
  );
}

function Paste({ biz }: { biz: string }) {
  const [author, setAuthor] = useState("");
  const [rating, setRating] = useState("5");
  const [text, setText] = useState("");
  const { busy, alert, run } = useAction();
  return (
    <form className="card stack" onSubmit={submit(() => run("add", async () => { await call(`/businesses/${biz}/reviews`, "POST", { author, rating: Number(rating), text }); go(`/app/today?business=${biz}`); }))}>
      <div className="tight"><h2>Paste a review</h2><p className="muted">Works for any site, and before Google is connected.</p></div>
      <Field label="Their name" value={author} set={setAuthor} required max={80} />
      <Pick label="Stars" value={rating} set={setRating} options={["5", "4", "3", "2", "1"].map((n) => [n, n])} />
      <Field label="What they wrote" value={text} set={setText} long max={4000} />
      {alert}
      <button className="btn main" disabled={Boolean(busy)}>{busy ? "Writing a reply..." : "Draft a reply"}</button>
    </form>
  );
}
