import { useEffect, useState } from "react";
import { AGENTS, BUSINESS_TYPES, type BusinessType, type SiteCheck } from "../../shared/catalog";
import { call, Field, go, Link, Loading, Logo, many, Pick, submit, useAction, useLoad, useUrl } from "../lib";

const Bar = () => (
  <div className="sitebar"><Logo /><Link to="/login" className="btn">Log in</Link></div>
);

/** What the visitor typed is kept, so nobody has to enter it again after signing up. */
export const typedSite = {
  get: () => sessionStorage.getItem("site") ?? "",
  set: (url: string, type = "") => { sessionStorage.setItem("site", url); sessionStorage.setItem("type", type); },
  type: () => (sessionStorage.getItem("type") || "") as BusinessType | "",
  clear: () => { sessionStorage.removeItem("site"); sessionStorage.removeItem("type"); },
};

function Ask({ typed = "" }: { typed?: string }) {
  const [url, setUrl] = useState(typed);
  return (
    <form className="ask" onSubmit={submit(() => go(`/report?site=${encodeURIComponent(url.trim())}`))}>
      <div><Field label="Your website address" value={url} set={setUrl} placeholder="mybusiness.com" inputMode="url" required max={300} /></div>
      <button className="btn main big" style={{ alignSelf: "end" }}>Get my free report</button>
    </form>
  );
}

export function Home() {
  return (
    <>
      <header className="hero"><div className="wrap">
        <Bar />
        <div className="stack" style={{ paddingTop: 40, gap: 22 }}>
          <h1>More calls and bookings from Google, without doing the marketing</h1>
          <p style={{ fontSize: 19, maxWidth: "36em" }}>A team of agents looks after your Google profile, website, reviews and posts. You approve the work from your phone.</p>
          <Ask />
          <p>See the fixes that would help most. No account needed.</p>
        </div>
      </div></header>
      <section className="band"><div className="wrap stack" style={{ gap: 28 }}>
        <h2>Set up in minutes, then a few taps a day</h2>
        <div className="two">
          {[["Add your business", "Type your web address. We read your hours, prices and services, and you correct them."],
            ["Read what the agents wrote", "Review replies, posts and pages, each checked against your own prices and offers."],
            ["Approve, and see what it did", "Every page shows the visits and the taps on Call and Book it brought."]].map(([a, b], i) => (
            <div key={a} className="row" style={{ alignItems: "start", flexWrap: "nowrap" }}><span className="num">{i + 1}</span><div className="tight"><h3>{a}</h3><p className="muted">{b}</p></div></div>
          ))}
        </div>
      </div></section>
      <section className="band pale"><div className="wrap two">
        <div className="stack"><h2>Nothing goes out until you say yes</h2><p>You read each reply, post and page before anyone else does. Change the words, reject it, or take most things back later.</p></div>
        <div className="card stack">
          <span className="tag" style={{ justifySelf: "start" }}>Example</span>
          <h3>Kim L. left 5 stars</h3>
          <p className="quote">"Lovely patio, and the kids ate everything."</p>
          <p className="draft">Thank you, Kim! Clean plates are the best review. See you all again soon.</p>
        </div>
      </div></section>
      <section className="band"><div className="wrap stack" style={{ gap: 28 }}>
        <div className="tight"><h2>Six agents, one team</h2><p className="muted">For salons, restaurants, plumbers, shops and anyone else who serves a town.</p></div>
        <div className="two">{Object.values(AGENTS).map((a) => <div key={a.name} className="tight"><h3>{a.name}</h3><p className="muted">{a.job}</p></div>)}</div>
      </div></section>
      <section className="band pale"><div className="wrap two">
        <div className="stack"><h2>Free to use right now</h2><p>Every agent, every screen, your whole team and more than one business. No card. If a fee ever starts, we tell you first and you decide.</p><Link to="/login" className="btn main big">Create my free account</Link></div>
        <div>
          {[["Do I need to install anything?", "No. The free report needs only your web address. To count visits and taps, you add one line to your website."],
            ["Can the agents post without me?", "Not unless you let them. The only job you can hand over today is replying to 5-star reviews, and only the owner can turn that on."],
            ["What if a draft gets something wrong?", "Prices, phone numbers, links and offers are compared with your saved facts, and anything that doesn't match is marked before you approve."],
            ["Can I leave?", "Yes. Download your data and close the account in Settings. You have 30 days to change your mind."]].map(([q, a]) => (
            <details key={q}><summary>{q}</summary><p style={{ marginTop: 8 }}>{a}</p></details>
          ))}
        </div>
      </div></section>
      <footer><div className="wrap row between"><Logo /><span className="muted small">Free while we build it with our first owners.</span></div></footer>
    </>
  );
}

export function Findings({ check, max }: { check: SiteCheck; max?: number }) {
  return (
    <div className="list">
      {check.findings.slice(0, max).map((f, i) => (
        <div key={f.id} className="row" style={{ alignItems: "start", flexWrap: "nowrap" }}>
          <span className="num">{i + 1}</span>
          <div className="tight"><h3>{f.title}</h3><p>{f.why}</p><p className="muted"><strong>What to do:</strong> {f.todo}</p></div>
        </div>
      ))}
    </div>
  );
}

export function Report() {
  const site = useUrl().searchParams.get("site") ?? "";
  const [type, setType] = useState<BusinessType | "">("");
  const [check, setCheck] = useState<SiteCheck>();
  const { problem, run, busy } = useAction();
  const load = (t: BusinessType | "") => run("load", async () => {
    const c = await call<SiteCheck>("/report", "POST", { url: site, type: t || undefined });
    setCheck(c);
    setType(c.type);
  });
  useEffect(() => { setCheck(undefined); void load(""); }, [site]);
  return (
    <>
      <header className="top"><div className="wrap"><Bar /><p style={{ marginTop: 16 }}>Free website report{check && `, health ${check.score} of 100`}</p>
        <h1>{check ? (check.findings.length ? many(Math.min(3, check.findings.length), "fix", "fixes") + ` for ${check.host}` : `${check.host} looks healthy`) : site}</h1></div></header>
      <main className="wrap stack" style={{ paddingTop: 28, maxWidth: 760, gap: 28 }}>
        {problem && <><p role="alert" className="note bad">{problem}</p><Ask key={site} typed={site} /></>}
        {!check && !problem && <p role="status">Reading your website. This takes a few seconds.</p>}
        {check && <>
          {check.findings.length > 0 && <section><h2>Fix {check.findings.length > 3 ? "these" : "this"} first</h2><p className="muted">From {many(check.pages.length, "page")} we read just now. Most helpful first.</p><Findings check={check} max={3} /></section>}
          {check.findings.length > 3 && <p className="muted">And {many(check.findings.length - 3, "smaller thing")} you'll see after signing up.</p>}
          <Pick label="Type of business" value={type || "other"} set={(t) => { setType(t); void load(t); }} options={Object.entries(BUSINESS_TYPES).map(([k, v]) => [k as BusinessType, v.label])} />
          <button className="btn main big" disabled={Boolean(busy)} onClick={() => { typedSite.set(check.url, type); go("/login"); }}>{check.findings.length ? "Fix these for me" : "Create my free account"}</button>
          {check.good.length > 0 && <section className="tight"><h3>Already good</h3><p className="muted">{check.good.join(". ")}.</p></section>}
          <p className="muted small">A web address can't show visits or button taps. Those start once you add our tag to the site.</p>
          <Link to="/">Check another site</Link>
        </>}
      </main>
    </>
  );
}

export function Login() {
  const url = useUrl();
  const config = useLoad("/config");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<{ email: string; devCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const { busy, alert, run } = useAction();
  const said = url.searchParams.get("problem");
  const send = () => run("send", async () => setSent(await call("/auth/code", "POST", { email })));
  if (!config.data) return <div className="narrow"><Loading error={config.error} /></div>;
  const { google, email: canEmail } = config.data;
  if (config.data.private) return (
    <form className="narrow stack" onSubmit={submit(() => run("check", async () => { await call("/auth/verify", "POST", { email, code }); go("/app"); }))}>
      <Logo />
      <div className="tight"><h1>Private test</h1><p className="muted">Only people who were invited can log in.</p></div>
      {said && <p role="alert" className="note bad">{said}</p>}
      <Field label="Email" type="email" autoComplete="username" value={email} set={setEmail} required max={200} />
      <Field label="Passcode" type="password" autoComplete="current-password" value={code} set={setCode} required max={200} />
      {alert}
      <button className="btn main big" disabled={Boolean(busy)}>{busy ? "Checking..." : "Log in"}</button>
    </form>
  );
  return (
    <div className="narrow stack">
      <Logo />
      {!sent ? <>
        <div className="tight"><h1>Log in or sign up</h1><p className="muted">It's the same step. There's no fee, no card and no password.</p></div>
        {said && <p role="alert" className="note bad">{said}</p>}
        {google && <a className="btn big" href="/oauth/google/login">Continue with Google</a>}
        {google && canEmail && <p className="muted" style={{ textAlign: "center" }}>or</p>}
        {canEmail && <form className="stack" onSubmit={submit(send)}>
          <Field label="Email" type="email" autoComplete="email" value={email} set={setEmail} required max={200} />
          {alert}
          <button className="btn main big" disabled={Boolean(busy)}>{busy ? "Sending..." : "Send me a code"}</button>
        </form>}
        {!google && !canEmail && <p className="note">Signing in isn't set up yet. Whoever runs this app needs to add email or Google sign-in first.</p>}
      </> : <form className="stack" onSubmit={submit(() => run("check", async () => { await call("/auth/verify", "POST", { email: sent.email, code }); go("/app"); }))}>
        <div className="tight"><h1>Check your email</h1><p>We sent a six-number code to {sent.email}. It works for 10 minutes.</p></div>
        {sent.devCode && <p className="note">Local test: your code is <strong>{sent.devCode}</strong></p>}
        <Field label="Code" value={code} set={setCode} inputMode="numeric" autoComplete="one-time-code" required max={9} />
        {alert}
        <button className="btn main big" disabled={Boolean(busy)}>Continue</button>
        <div className="row"><button type="button" className="btn plain" onClick={send}>Send a new code</button><button type="button" className="btn plain" onClick={() => setSent(null)}>Use another email</button></div>
      </form>}
    </div>
  );
}
