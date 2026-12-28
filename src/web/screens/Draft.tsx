import { useState } from "react";
import { DRAFT_FIELDS } from "../../shared/catalog";
import { pageToHtml } from "../../shared/page";
import { call, Field, useAction, useToast, when } from "../lib";

export type DraftView = {
  id: string; businessId: string; business: string; agent: string; kind: string; title: string; reason: string; body: Record<string, string>; target: any;
  checks: string[]; status: string; error: string | null; goes: string; went: string; since: { visits: number; taps: number } | null; canUndo: boolean; link: string | null; createdAt: number; decidedAt: number | null; decidedBy: string | null;
};

const GOES: Record<string, string> = {
  review_reply: "Public reply on Google", social_post: "Post", page: "New web page", page_fix: "Website wording", lead_reply: "Email to one person", campaign_email: "Email to customers",
};
const BY_HAND: Record<string, string> = {
  review_reply: "Copy it, then paste it as your reply on Google.",
  social_post: "Copy each version and post it, or connect Google or Facebook in Settings so we do it next time.",
  page: "Copy it into a new page on your website, or connect WordPress in Settings so we do it next time.",
  page_fix: "In your website builder, open this page's SEO settings and paste both lines.",
};

export function DraftCard({ d, showBusiness, changed, may }: { d: DraftView; showBusiness?: boolean; changed: () => Promise<void>; may: boolean }) {
  const [mode, setMode] = useState<"" | "edit" | "reject" | "rewrite">("");
  const [body, setBody] = useState(d.body);
  const [note, setNote] = useState("");
  const { busy, alert, run } = useAction();
  const say = useToast();
  const fields = DRAFT_FIELDS[d.kind] ?? [];

  const act = (action: string, input: unknown, done: (r: any) => string) => run(action, async () => {
    const r = await call(`/drafts/${d.id}/${action}`, "POST", input);
    setMode("");
    setNote("");
    await changed();
    say(done(r));
  });
  const approve = () => act("approve", {}, (r) => ({ ready: "Approved. Now copy it to where it goes.", sending: "Approved. The emails are going out now.", failed: "That didn't go out. The reason is on the draft." } as Record<string, string>)[r.status] ?? "Approved and out.");
  const save = () => run("save", async () => { await call(`/drafts/${d.id}`, "PATCH", { body }); setMode(""); await changed(); });
  // A page is copied with its headings and lists, so it pastes into a website builder ready to use.
  const isPage = (key: string) => d.kind === "page" && key === "body";
  const copy = (key: string) => run("copy", async () => {
    const text = d.body[key]!;
    const blob = (type: string, s: string) => new Blob([s], { type });
    if (isPage(key)) await navigator.clipboard.write([new ClipboardItem({ "text/html": blob("text/html", pageToHtml(text)), "text/plain": blob("text/plain", text.replace(/^#+ |\*\*/gm, "")) })]);
    else await navigator.clipboard.writeText(text);
    say("Copied.");
  });
  const disabled = Boolean(busy);

  return (
    <article className="card stack">
      <div className="tight">
        <div className="row">
          <span className={`tag ${d.status === "failed" || d.status === "ready" ? "orange" : "blue"}`}>{d.status === "ready" ? "Approved, needs posting" : d.status === "failed" ? "Didn't go out" : d.status === "publishing" ? "Going out" : GOES[d.kind]}</span>
          <span className="muted small">{showBusiness ? `${d.business}, ` : ""}{when(d.createdAt)}</span>
        </div>
        <h2>{d.title}</h2>
        <p className={d.kind === "review_reply" || d.kind === "lead_reply" ? "quote pre" : "muted pre"}>{d.reason}</p>
      </div>

      {d.error && <p className="note bad">{d.error}</p>}
      {d.checks.length > 0 && <div className="note"><strong>Check before you approve</strong><ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>{d.checks.map((c) => <li key={c}>{c}</li>)}</ul></div>}
      {d.status === "ready" && <p className="note">{BY_HAND[d.kind]}</p>}

      {mode === "edit" ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {fields.map((f) => <Field key={f.key} label={f.label} long={f.long} value={body[f.key] ?? ""} set={(v) => setBody({ ...body, [f.key]: v })} />)}
          <div className="row"><button className="btn main" disabled={disabled}>Save changes</button><button type="button" className="btn" onClick={() => setMode("")}>Cancel</button></div>
        </form>
      ) : (
        fields.filter((f) => d.body[f.key]).map((f) => (
          <div key={f.key} className="tight">
            {fields.length > 1 && <h3 style={{ fontSize: 15 }}>{f.label}</h3>}
            {isPage(f.key)
              ? <div className="draft page" dangerouslySetInnerHTML={{ __html: pageToHtml(d.body[f.key]!) /* escapes everything it's given */ }} />
              : <p className="draft pre">{d.body[f.key]}</p>}
            {d.status === "ready" && <div><button className="btn" aria-label={`Copy: ${f.label}`} onClick={() => copy(f.key)}>Copy</button></div>}
          </div>
        ))
      )}
      {!d.checks.length && d.status === "waiting" && !mode && <p className="muted small">Prices, phone numbers, links and offers match your facts.</p>}
      {d.goes && d.status === "waiting" && !mode && <p className="muted small">{d.goes}</p>}
      {alert}

      {may && mode === "" && d.status !== "publishing" && (
        <div className="row">
          {d.status === "ready"
            ? <button className="btn main" disabled={disabled} onClick={() => act("posted", {}, () => "Marked as posted.")}>I posted it</button>
            : <button className="btn main" disabled={disabled} onClick={approve}>{busy === "approve" ? "Sending..." : d.status === "failed" ? "Try again" : d.kind === "lead_reply" ? "Send reply" : "Approve"}</button>}
          <button className="btn" disabled={disabled} onClick={() => { setBody(d.body); setMode("edit"); }}>Edit</button>
          {d.status === "waiting" && <button className="btn" disabled={disabled} onClick={() => setMode("rewrite")}>Write it again</button>}
          <button className="btn" disabled={disabled} onClick={() => setMode("reject")}>{d.status === "waiting" ? "Reject" : "Drop it"}</button>
        </div>
      )}
      {(mode === "reject" || mode === "rewrite") && (
        <form className="stack" onSubmit={(e) => {
          e.preventDefault();
          void (mode === "reject" ? act("reject", { reason: note }, (r) => (r.status === "published" ? "Kept what went out. You can undo it in History." : note ? "Rejected. The agent will use your reason next time." : "Rejected.")) : act("rewrite", { note }, () => "Here's the new version."));
        }}>
          <Field label={mode === "reject" ? "What was wrong?" : "What should change?"} hint={mode === "reject" ? "Optional. The agent uses this next time." : "Such as: shorter, mention parking"} value={note} set={setNote} max={mode === "reject" ? 300 : 500} />
          <div className="row"><button className="btn main" disabled={disabled}>{busy === "rewrite" ? "Writing..." : mode === "reject" ? "Reject it" : "Write it again"}</button><button type="button" className="btn" disabled={disabled} onClick={() => setMode("")}>Cancel</button></div>
        </form>
      )}
    </article>
  );
}
