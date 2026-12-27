import { type Env, UserError } from "./env";
import { callJson, jsonBody, service } from "./http";
import { escapeHtml } from "./util";

type Mail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  fromName?: string;
  replyTo?: string;
  headers?: Record<string, string>;
};

export const emailReady = (env: Env) => Boolean(env.EMAIL_FROM && (env.RESEND_API_KEY || env.EMAIL));

export async function sendEmail(env: Env, m: Mail) {
  if (!emailReady(env)) throw new UserError("Email isn't set up yet, so this couldn't be sent.", 503);
  const name = (m.fromName ?? env.APP_NAME).replace(/["<>\r\n]/g, "");
  const subject = m.subject.replace(/[\r\n]+/g, " ");
  const html = m.html ?? textToHtml(m.text);
  if (env.RESEND_API_KEY) {
    await callJson("Email", `${service(env, "https://api.resend.com")}/emails`, jsonBody(
      { from: `"${name}" <${env.EMAIL_FROM}>`, to: [m.to], subject, text: m.text, html, reply_to: m.replyTo, headers: m.headers },
      { authorization: `Bearer ${env.RESEND_API_KEY}` },
    ));
    return;
  }
  await env.EMAIL!.send({
    from: { email: env.EMAIL_FROM, name },
    to: m.to,
    subject,
    text: m.text,
    html,
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
    ...(m.headers ? { headers: m.headers } : {}),
  });
}

export const textToHtml = (text: string) =>
  `<div style="font:16px/1.5 system-ui,sans-serif;color:#10223a;max-width:560px">${text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p)
      .replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)
      .replace(/\n/g, "<br>")}</p>`)
    .join("")}</div>`;

export const validEmail = (s: unknown): string => {
  const e = typeof s === "string" ? s.trim().toLowerCase() : "";
  if (e.length > 200 || !/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(e)) throw new UserError("Check the email address.");
  return e;
};
