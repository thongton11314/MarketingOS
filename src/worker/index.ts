import { Hono } from "hono";
import { api } from "./api";
import { type App, isPrivate } from "./auth";
import { tick } from "./cron";
import { customer } from "./customer";
import { type Env, UserError } from "./env";
import { ServiceError } from "./http";
import { oauth } from "./oauth";
import { recordEvent, TAG_SCRIPT } from "./tag";

const app = new Hono<App>();

app.use("*", async (c, next) => {
  await next();
  c.header("x-content-type-options", "nosniff");
  c.header("referrer-policy", "strict-origin-when-cross-origin");
  if (isPrivate(c.env)) c.header("x-robots-tag", "noindex");
  if (c.req.path !== "/t.js" && c.req.path !== "/e") {
    c.header("x-frame-options", "DENY");
    c.header("cache-control", "no-store");
  }
});

app.get("/t.js", (c) => c.body(TAG_SCRIPT, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" }));
app.post("/e", recordEvent);
app.route("/api", api);
app.route("/oauth", oauth);
app.route("/", customer);
app.notFound((c) => c.json({ error: "Not found." }, 404));

app.onError((e, c) => {
  if (e instanceof UserError) return c.json({ error: e.message }, e.status);
  if (e instanceof ServiceError) return c.json({ error: e.message }, 502);
  console.error(c.req.method, c.req.path, e);
  return c.json({ error: "Something went wrong on our side. Try again." }, 500);
});

export default {
  fetch: app.fetch,
  scheduled: (_event, env, ctx) => ctx.waitUntil(tick(env)),
} satisfies ExportedHandler<Env>;
