import { defineConfig } from "@playwright/test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = dirname(fileURLToPath(import.meta.url));
const pnpm = process.env.CI ? "pnpm" : "npx --yes corepack pnpm";

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/warmup.ts",
  forbidOnly: !!process.env.CI,
  testIgnore: [
    "production-startup.spec.ts",
    "comment-typing-performance.spec.ts",
    "comment-session-performance.spec.ts",
    "offscreen-comments-performance.spec.ts",
  ],
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    headless: true,
    baseURL: "http://127.0.0.1:4173",
    trace: process.env.CATALEX_PW_TRACE ? "retain-on-failure" : "off",
    video: process.env.CATALEX_PW_VIDEO ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `${pnpm} dev --host 127.0.0.1 --port 4173 --strictPort`,
    env: { CATALEX_TEST_DISABLE_HMR: "1" },
    cwd: projectDir,
    url: "http://127.0.0.1:4173",
    timeout: 120_000,
    reuseExistingServer: !process.env.CI,
  },
});
