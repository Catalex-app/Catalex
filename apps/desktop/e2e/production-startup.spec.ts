import { readdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

async function builtAsset(pattern: RegExp) {
  const assets = await readdir(
    new URL("../dist/renderer/assets/", import.meta.url),
  );
  const matches = assets.filter((name) => pattern.test(name));
  expect(
    matches,
    `Expected one production asset matching ${pattern}`,
  ).toHaveLength(1);
  return `/assets/${matches[0]}`;
}

test.beforeEach(async ({ page }) => {
  // The shell references Google Fonts. Keep startup independent of the network.
  await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
});

test("production MathJax chunk renders without external resources", async ({
  page,
  baseURL,
}) => {
  const chunk = await builtAsset(/^markdown-mathjax-[\w-]+\.js$/);
  const externalRequests: string[] = [];
  await page.goto("/?debug");
  await expect(
    page.getByRole("heading", { name: "Debug", exact: true }),
  ).toBeVisible();
  // Count every external request from loading the chunk through rendering.
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== baseURL) {
      externalRequests.push(url.href);
      await route.abort();
    } else {
      await route.continue();
    }
  });
  const result = await page.evaluate(async (chunk) => {
    const { default: mathjax } = await import(chunk);
    const tree = {
      type: "root",
      children: ["x^2", String.raw`\frac{a}{b}`].map((value) => ({
        type: "element",
        tagName: "code",
        properties: { className: ["math-inline"] },
        children: [{ type: "text", value }],
      })),
    };
    const errors: string[] = [];
    mathjax()(tree, { message: (message: string) => errors.push(message) });
    const output = JSON.stringify(tree);
    return {
      errors,
      equations: (output.match(/"tagName":"mjx-container"/g) ?? []).length,
      paths: (output.match(/"tagName":"path"/g) ?? []).length,
    };
  }, chunk);
  expect(result.errors).toEqual([]);
  expect(result.equations).toBe(2);
  expect(result.paths).toBeGreaterThan(0);
  expect(externalRequests).toEqual([]);
});

// Production retains diagnostics but deliberately excludes dev harnesses.
for (const [name, url, ready] of [
  ["onboarding", "/", '[data-testid="onboarding"] #onboarding-title'],
  [
    "settings",
    "/?settings=1",
    '[data-settings-row-id="appearance-theme"] [role="radiogroup"]',
  ],
  ["diagnostics", "/?debug", 'role=heading[name="Debug"]'],
]) {
  test(`production ${name} starts without module initialization errors`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await expect(page.locator("#loading-screen")).toBeHidden();
    await expect(page.locator(ready).first()).toBeVisible();
    await expect(page.getByText("App failed to start")).toHaveCount(0);
    expect(errors).toEqual([]);
    await saveEvidence(page, `test-results/production-${name}.png`);
  });
}

test("production PDF worker initializes WebAssembly and reads a paper", async ({
  page,
}) => {
  const workerPath = await builtAsset(/^mupdf-worker-[\w-]+\.js$/);
  await page.goto("/?debug");
  const pages = await page.evaluate(async (workerPath) => {
    const pdf = await (
      await fetch("/examples/paper-standard/main.pdf")
    ).arrayBuffer();
    const worker = new Worker(workerPath, { type: "module" });
    try {
      return await new Promise<number>((resolve, reject) => {
        worker.onerror = (event) => reject(new Error(event.message));
        worker.onmessage = ({ data: [type, id, value] }) => {
          if (type === "INIT" && value.includes("openDocument")) {
            worker.postMessage(
              ["openDocument", 1, [pdf, "application/pdf"]],
              [pdf],
            );
          } else if (type === "RESULT" && id === 1) {
            worker.postMessage(["countPages", 2, [value]]);
          } else if (type === "RESULT" && id === 2) {
            resolve(value);
          } else {
            reject(
              new Error(`Unexpected MuPDF response: ${JSON.stringify(value)}`),
            );
          }
        };
      });
    } finally {
      worker.terminate();
    }
  }, workerPath);
  expect(pages).toBeGreaterThan(0);
});
