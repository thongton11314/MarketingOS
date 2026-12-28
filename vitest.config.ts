import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/**/*.test.ts"], globalSetup: "test/start.ts", testTimeout: 30_000, hookTimeout: 90_000 },
});
