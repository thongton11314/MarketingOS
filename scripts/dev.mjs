// Runs the whole app on this computer: npm run dev, then open http://localhost:8787
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { startFakes } from "./fakes.mjs";

const npx = (...args) => ["npx", args, { stdio: "inherit", shell: process.platform === "win32" }];
if (!existsSync(".dev.vars")) copyFileSync(".dev.vars.example", ".dev.vars");
for (const step of [npx("vite", "build"), npx("wrangler", "d1", "migrations", "apply", "DB", "--local")])
  if (spawnSync(...step).status) process.exit(1);

await startFakes();
console.log("\nSample website to try: localhost:8790\n");
const running = [spawn(...npx("vite", "build", "--watch", "--logLevel", "warn")), spawn(...npx("wrangler", "dev", "--port", "8787"))];
const stop = () => { running.forEach((p) => p.kill()); process.exit(); };
process.on("SIGINT", stop);
running[1].on("exit", stop);
