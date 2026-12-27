import type { AgentId } from "../shared/catalog";
import { runAgent } from "./agents";
import { sendCampaigns } from "./drafts";
import { emailReady, sendEmail } from "./email";
import type { Business, Env } from "./env";
import { dueMarket } from "./market";
import { DAY, dayIn, hourIn, log, setting } from "./util";

/** Runs every 15 minutes. Each part does a little, so a long queue is worked through over several runs. */
export async function tick(env: Env) {
  const origin = env.APP_URL?.replace(/\/$/, "");
  const running = (await setting(env, "stopped")) !== "1";
  const steps: [string, () => Promise<unknown>][] = [["cleanup", () => cleanUp(env)]];
  // Without an address, the unsubscribe link wouldn't work, so no customer email leaves.
  if (origin) steps.push(["check-ins", () => checkIns(env, origin)]);
  if (origin && running) steps.push(["campaigns", () => sendCampaigns(env, origin)]);
  if (running) steps.push(["agents", () => dueAgents(env)], ["market", () => dueMarket(env)]);
  for (const [name, step] of steps) {
    try {
      await step();
    } catch (e) {
      console.error("cron", name, e);
      await log(env, { actor: "Schedule", action: "Had a problem", detail: name, problem: true }).catch(() => {});
    }
  }
}

async function dueAgents(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT b.*, g.agent, g.next_run_at FROM agents g JOIN businesses b ON b.id = g.business_id JOIN accounts a ON a.id = b.account_id
     WHERE g.level <> 'off' AND g.next_run_at <= ? AND a.closes_at IS NULL
     ORDER BY g.agent = 'leads' DESC, g.next_run_at LIMIT 12`,
  ).bind(Date.now()).all<Business & { agent: AgentId; next_run_at: number }>();
  for (const { agent, next_run_at, ...b } of results) {
    // Moving the time first stops a second run from picking up the same job.
    const mine = await env.DB.prepare("UPDATE agents SET next_run_at = ? WHERE business_id = ? AND agent = ? AND next_run_at = ?")
      .bind(Date.now() + 3_600_000, b.id, agent, next_run_at).run();
    if (mine.meta.changes) await runAgent(env, b, agent).catch(() => {}); // already logged for the owner
  }
}

/** One email around 8 AM when something is waiting. Never more than one a day. */
async function checkIns(env: Env, origin: string) {
  if (!emailReady(env)) return;
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.email, u.last_checkin_day, MIN(b.timezone) AS timezone, COUNT(*) AS n FROM users u
     JOIN members m ON m.user_id = u.id AND m.role <> 'staff' JOIN accounts a ON a.id = m.account_id AND a.closes_at IS NULL
     JOIN businesses b ON b.account_id = a.id JOIN drafts d ON d.business_id = b.id AND d.status IN ('waiting', 'failed', 'ready')
     WHERE u.checkin = 1 GROUP BY u.id`,
  ).all<{ id: string; email: string; last_checkin_day: string | null; timezone: string; n: number }>();
  for (const u of results) {
    const today = dayIn(u.timezone);
    if (u.last_checkin_day === today || hourIn(u.timezone) !== 8) continue;
    const mine = await env.DB.prepare("UPDATE users SET last_checkin_day = ?1 WHERE id = ?2 AND last_checkin_day IS NOT ?1").bind(today, u.id).run();
    if (!mine.meta.changes) continue;
    await sendEmail(env, {
      to: u.email, subject: u.n === 1 ? "1 draft needs your OK" : `${u.n} drafts need your OK`,
      text: `Good morning. ${u.n === 1 ? "One draft is" : `${u.n} drafts are`} waiting. Nothing goes out until you approve it.\n\nOpen your list: ${origin}/app\n\nYou can turn this email off under Settings, Account.`,
    }).catch((e) => console.error("check-in", e));
  }
}

async function cleanUp(env: Env) {
  const now = Date.now();
  const db = env.DB;
  await db.batch([
    // The app stopped halfway through publishing. Nobody knows whether it went out, so say that.
    db.prepare("UPDATE drafts SET status = 'failed', error = 'We lost track of this one. It may have gone out, so look before you try again.' WHERE status = 'publishing' AND decided_at < ?").bind(now - 600_000),
    db.prepare("UPDATE campaign_sends SET status = 'failed' WHERE status = 'claimed' AND draft_id IN (SELECT id FROM drafts WHERE status = 'sending' AND decided_at < ?)").bind(now - DAY),
    db.prepare("DELETE FROM accounts WHERE closes_at < ?").bind(now),
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM login_codes WHERE expires_at < ?").bind(now - DAY),
    db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM invites WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM rate_limits WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM events WHERE created_at < ?").bind(now - 400 * DAY),
    db.prepare("DELETE FROM activity WHERE created_at < ?").bind(now - 400 * DAY),
  ]);
}
