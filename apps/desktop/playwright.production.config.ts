import { defineConfig } from "@playwright/test";

const pnpm = process.env.CI ? "pnpm" : "npx --yes corepack pnpm";

export default defineConfig({
  testDir: "./e2e",
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  testMatch: "production-startup.spec.ts",
  use: { baseURL: "http://127.0.0.1:4175", screenshot: "only-on-failure" },
  webServer: {
    command: `${pnpm} exec vite preview --host 127.0.0.1 --port 4175 --strictPort`,
    url: "http://127.0.0.1:4175",
    reuseExistingServer: false,
  },
});
