import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakes } from "../scripts/fakes.mjs";

export const APP = "http://localhost:8797";
export const OUTSIDE = "http://localhost:8791";

/** Starts the real Worker with an empty database, and the stand-in services. */
export default async function start() {
  const dir = mkdtempSync(join(tmpdir(), "marketingos-"));
  const fakes = await startFakes(8791);
  const config = {
    DEV_MODE: "1", FAKE_SERVICES: OUTSIDE, APP_URL: APP, APP_SECRET: "test-secret-test-secret-test-secret", ADMIN_EMAILS: "admin@example.com",
    EMAIL_FROM: "hello@example.com", ANTHROPIC_API_KEY: "fake", RESEND_API_KEY: "fake", GOOGLE_CLIENT_ID: "fake", GOOGLE_CLIENT_SECRET: "fake",
    GOOGLE_PLACES_KEY: "fake", META_APP_ID: "fake", META_APP_SECRET: "fake",
  };
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", dir], { stdio: "pipe" });
  const vars = Object.entries(config).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
  const app: ChildProcess = spawn("npx", ["wrangler", "dev", "--port", "8797", "--inspector-port", "0", "--persist-to", dir, "--log-level", "warn", ...vars], { stdio: ["ignore", "inherit", "inherit"], detached: true });
  const stop = () => {
    try { process.kill(-app.pid!); } catch {}
    fakes.server.close();
    fakes.server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  };
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${APP}/api/config`).then((r) => r.ok, () => false)) return stop;
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error("The app didn't start.");
}
