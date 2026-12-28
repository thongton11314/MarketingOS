import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakes } from "../scripts/fakes.mjs";

export const APP = "http://localhost:8797";
export const OUTSIDE = "http://localhost:8791";

/** A second copy, set up as a private test. */
export const PRIVATE = "http://localhost:8798";
export const PASSCODE = "a long private passcode";

/** Starts the real Worker twice, each with an empty database, and the stand-in services. */
export default async function start() {
  const fakes = await startFakes(8791);
  const config = {
    DEV_MODE: "1", FAKE_SERVICES: OUTSIDE, APP_URL: APP, APP_SECRET: "test-secret-test-secret-test-secret", ADMIN_EMAILS: "admin@example.com",
    EMAIL_FROM: "hello@example.com", ANTHROPIC_API_KEY: "fake", RESEND_API_KEY: "fake", GOOGLE_CLIENT_ID: "fake", GOOGLE_CLIENT_SECRET: "fake",
    GOOGLE_PLACES_KEY: "fake", META_APP_ID: "fake", META_APP_SECRET: "fake",
  };
  const run = (port: string, settings: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "marketingos-"));
    execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", dir], { stdio: "pipe" });
    const vars = Object.entries(settings).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
    const app: ChildProcess = spawn("npx", ["wrangler", "dev", "--port", port, "--inspector-port", "0", "--persist-to", dir, "--log-level", "warn", ...vars], { stdio: ["ignore", "inherit", "inherit"], detached: true });
    return () => {
      try { process.kill(-app.pid!); } catch {}
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    };
  };
  const stops = [run("8797", config), run("8798", { ...config, APP_URL: PRIVATE, PRIVATE_PASSCODE: PASSCODE })];
  const stop = () => {
    for (const s of stops) s();
    fakes.server.close();
    fakes.server.closeAllConnections();
  };
  for (let i = 0; i < 120; i++) {
    if ((await Promise.all([APP, PRIVATE].map((a) => fetch(`${a}/api/config`).then((r) => r.ok, () => false)))).every(Boolean)) return stop;
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error("The app didn't start.");
}
