import { useState } from "react";
import { call, day, Field, go, Link, Loading, many, Pick, submit, useAction, useLoad } from "../lib";
import { Table } from "./Insights";
import { type Screen, Subs, Title } from "./Owner";

const SUBS = [["reviews", "Reviews"], ["searches", "Google searches"]] as const;

export function Found({ biz, sub }: Screen) {
  const now = sub === "searches" ? "searches" : "reviews";
  const nums = useLoad(`/businesses/${biz.id}/insights?days=28`);
  const reviews = useLoad<any[]>(now === "reviews" ? `/businesses/${biz.id}/reviews` : null);
  const google = biz.connections.some((c) => c.provider === "google" && c.status === "connected");
  const unanswered = reviews.data?.filter((r) => !r.reply).length ?? 0;
  return (
    <>
      <Title sub={now === "reviews" ? "The Reviews agent drafts a reply to each one." : "What people typed before Google showed your site."}>
        {now === "reviews" ? (!reviews.data ? "Reviews" : !reviews.data.length ? "No reviews here yet" : unanswered ? `${many(unanswered, "review")} without an answer` : "Every review is answered") : "How you show up in Google"}
      </Title>
      <main className="wrap">
        <Subs tab="found" now={now} items={SUBS} businessId={biz.id} />
        {now === "searches" && (!nums.data ? <Loading error={nums.error} /> : nums.data.searches.length ? <div className="stack">
          <p className="muted">Average place in Google for the last four weeks. Lower is better, and 1 is the top.</p>
          <Table heads={["Search", "Clicks", "Times shown", "Place", "Before"]} rows={nums.data.searches.map((s: any) => [s.term, s.clicks, s.impressions, Math.round(s.position * 10) / 10, s.previous_position === null ? "New" : (Math.round(s.previous_position * 10) / 10).toString()])} />
        </div> : <p className="card pale">{google ? "Nothing yet. This needs your website to be in Google Search Console under the same Google sign-in. Numbers arrive about three days late." : <>Connect Google to see the searches that show your site. <Link to={`/app/settings/connections?business=${biz.id}`}>Open connections</Link></>}</p>)}
        {now === "reviews" && (!reviews.data ? <Loading error={reviews.error} /> : <div className="two">
          <section className="list">{reviews.data.length ? reviews.data.map((r) => (
            <div key={r.id} className="tight"><div className="row between"><strong>{r.author}</strong><span className="muted small">{many(r.rating, "star")}, {day(r.reviewed_at)}</span></div>
              {r.text && <p className="quote pre">{r.text}</p>}{r.reply ? <p className="draft pre">{r.reply}</p> : <span className="tag orange" style={{ justifySelf: "start" }}>No answer yet</span>}</div>
          )) : <p className="muted">{google ? "Google hasn't sent any reviews yet. We look every day." : "Connect Google and they arrive by themselves, or paste one in."}</p>}</section>
          {biz.role !== "staff" && <Paste biz={biz.id} />}
        </div>)}
      </main>
    </>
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
