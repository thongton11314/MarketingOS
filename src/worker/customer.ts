import { Hono } from "hono";
import { runSoon } from "./agents";
import type { App } from "./auth";
import { emailReady, sendEmail, validEmail } from "./email";
import { type Env, UserError } from "./env";
import { escapeHtml as h, id, randomToken, rateLimit } from "./util";

// The two pages a business's own customers see. Plain HTML, so they work on any phone.
export const customer = new Hono<App>();

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${h(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;color:#10223a;margin:0;padding:32px 20px;background:#fff}main{max-width:480px;margin:0 auto}
h1{font-size:26px;line-height:1.2;margin:0 0 8px}label{display:block;font-weight:600;margin:16px 0 4px}
input,textarea{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border:1px solid #7b8a9c;border-radius:10px}
.check{display:flex;gap:10px;font-weight:400}.check input{width:22px;height:22px;flex:none}
button{margin-top:20px;min-height:48px;padding:0 22px;border:0;border-radius:10px;background:#ff7a1a;color:#10223a;font:600 16px system-ui;cursor:pointer}
.trap{position:absolute;left:-9999px}.muted{color:#465870}</style></head><body><main>${body}</main></body></html>`;

const contactOf = (c: any) =>
  c.env.DB.prepare("SELECT c.*, b.name AS business FROM contacts c JOIN businesses b ON b.id = c.business_id WHERE unsubscribe_token = ?").bind(c.req.param("token")).first();

customer.get("/u/:token", async (c) => {
  const who = await contactOf(c);
  if (!who) return c.html(page("Not found", "<h1>This link doesn't work any more</h1>"), 404);
  // Mail scanners open links, so leaving takes one tap here. Mail apps with their own button skip this page.
  return c.html(page("Unsubscribe", who.consent
    ? `<h1>Stop emails from ${h(who.business)}?</h1><p>We'll stop right away. You don't need to sign in.</p><form method="post"><button>Unsubscribe</button></form>`
    : `<h1>You're unsubscribed</h1><p>${h(who.business)} won't send you any more offers.</p>`));
});

customer.post("/u/:token", async (c) => {
  const who = await contactOf(c);
  if (!who) return c.html(page("Not found", "<h1>This link doesn't work any more</h1>"), 404);
  if (who.consent)
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE contacts SET consent = 0, consent_source = 'Unsubscribe link', consent_at = ? WHERE id = ?").bind(Date.now(), who.id),
      c.env.DB.prepare("INSERT INTO consent_log VALUES (?,?,?,0,'Unsubscribe link',?)").bind(id(), who.business_id, who.email, Date.now()),
    ]);
  return c.html(page("Unsubscribed", `<h1>Done. No more emails.</h1><p>${h(who.business)} won't send you any more offers.</p>`));
});

const businessOf = (c: any) =>
  c.env.DB.prepare("SELECT b.id, b.name FROM businesses b JOIN accounts a ON a.id = b.account_id WHERE tag_key = ? AND a.closes_at IS NULL").bind(c.req.param("key")).first();

/** A quick answer wins the customer, so the team hears about a message right away. */
async function tellTeam(env: Env, b: { id: string; name: string }, from: string, message: string, origin: string) {
  if (!emailReady(env)) return;
  await rateLimit(env, `message-mail:${b.id}`, 20, 86_400_000);
  const { results } = await env.DB.prepare(
    "SELECT u.email FROM users u JOIN members m ON m.user_id = u.id JOIN businesses b ON b.account_id = m.account_id WHERE b.id = ? AND u.checkin = 1 LIMIT 10",
  ).bind(b.id).all<{ email: string }>();
  for (const { email } of results)
    await sendEmail(env, {
      to: email, subject: `${from} wrote to ${b.name}`,
      text: `${from} wrote:\n\n${message}\n\nA reply is being drafted. Read it and send it here: ${env.APP_URL?.replace(/\/$/, "") ?? origin}/app/customers?business=${b.id}\n\nYou can turn these emails off under Settings, Account.`,
    }).catch((e) => console.error("new message", e));
}

const form = (name: string, problem = "", v: Record<string, string> = {}) => page(`Contact ${name}`, `
<h1>Message ${h(name)}</h1>${problem ? `<p role="alert"><strong>${h(problem)}</strong></p>` : ""}
<form method="post">
<label for="name">Name</label><input id="name" name="name" required maxlength="80" autocomplete="name" value="${h(v.name ?? "")}">
<label for="email">Email</label><input id="email" name="email" type="email" required maxlength="200" autocomplete="email" value="${h(v.email ?? "")}">
<label for="message">Message</label><textarea id="message" name="message" rows="5" required maxlength="2000">${h(v.message ?? "")}</textarea>
<div class="trap" aria-hidden="true"><label>Leave this empty<input name="company" tabindex="-1" autocomplete="off"></label></div>
<label class="check"><input type="checkbox" name="offers" value="yes"><span>Email me offers from ${h(name)}, about once a month. You can stop any time.</span></label>
<button>Send</button></form>`);

customer.get("/f/:key", async (c) => {
  const b = await businessOf(c);
  return b ? c.html(form(b.name)) : c.html(page("Not found", "<h1>This form doesn't exist</h1>"), 404);
});

customer.post("/f/:key", async (c) => {
  const b = await businessOf(c);
  if (!b) return c.html(page("Not found", "<h1>This form doesn't exist</h1>"), 404);
  const data = await c.req.parseBody();
  const v = Object.fromEntries(["name", "email", "message", "company", "offers"].map((k) => [k, typeof data[k] === "string" ? (data[k] as string).trim() : ""]));
  const thanks = c.html(page("Sent", `<h1>Thanks, we got it</h1><p>${h(b.name)} will answer by email.</p>`));
  if (v.company) return thanks; // only bots see that box
  try {
    await rateLimit(c.env, `form:${b.id}:${c.req.header("cf-connecting-ip") ?? "local"}`, 5, 3_600_000);
    await rateLimit(c.env, `form:${b.id}`, 100, 86_400_000);
    const email = validEmail(v.email);
    if (!v.name || !v.message) throw new UserError("Fill in your name and message.");
    const name = v.name.slice(0, 80);
    const now = Date.now();
    await c.env.DB.prepare("INSERT INTO leads (id, business_id, name, email, message, source, created_at) VALUES (?,?,?,?,?,'Contact form',?)")
      .bind(id(), b.id, name, email, v.message.slice(0, 2000), now).run();
    if (v.offers === "yes")
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO contacts (id, business_id, name, email, consent, consent_source, consent_at, unsubscribe_token, created_at) VALUES (?,?,?,?,1,'Contact form',?,?,?)
           ON CONFLICT (business_id, email) DO UPDATE SET consent = 1, consent_source = 'Contact form', consent_at = excluded.consent_at`,
        ).bind(id(), b.id, name, email, now, randomToken(24), now),
        c.env.DB.prepare("INSERT INTO consent_log VALUES (?,?,?,1,'Contact form',?)").bind(id(), b.id, email, now),
      ]);
    await runSoon(c.env, b.id, "leads");
    c.executionCtx.waitUntil(tellTeam(c.env, b, name, v.message.slice(0, 2000), new URL(c.req.url).origin).catch((e) => console.error("new message", e)));
    return thanks;
  } catch (e) {
    if (e instanceof UserError) return c.html(form(b.name, e.message, v), e.status);
    throw e;
  }
});
