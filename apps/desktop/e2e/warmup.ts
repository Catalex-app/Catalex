import { chromium, type FullConfig } from "@playwright/test";

// Warm Vite's cold dependency optimization, CSS pipeline, and shared workspace
// modules once after webServer starts, so the first parallel workers do not
// spend their per-test 30s budget waiting on cold server compilation.
export default async function warmup(config: FullConfig) {
  const baseURL = config.projects[0]?.use?.baseURL ?? "http://127.0.0.1:4173";
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("https://fonts.googleapis.com/**", (route) =>
      route.abort(),
    );
    await page.goto(`${baseURL}/?debug=agent-concurrency`, { timeout: 90_000 });
    await page
      .getByRole("button", { name: "Finish Agent A" })
      .waitFor({ timeout: 90_000 });
  } finally {
    await browser.close();
  }
}
