import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

const CONFERENCES = `
- title: RTAS
  confs:
    - year: 2027
      timeline:
        - deadline: '2026-11-10 23:59:59'
          comment: 'first round'
      timezone: UTC+0
- title: REFSQ
  confs:
    - year: 2027
      timeline:
        - deadline: '2026-11-12 23:59:59'
          comment: 'second round'
      timezone: UTC+0
- title: RSS
  confs:
    - year: 2027
      timeline:
        - abstract_deadline: '2026-12-01 23:59:59'
          deadline: '2026-12-08 23:59:59'
      timezone: UTC+0
`;

test("exact conferences lead earlier fuzzy matches in the settings picker", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1120, height: 780 });
  await page.clock.setFixedTime(new Date("2026-11-03T00:00:00Z"));
  await page.route("https://ccfddl.com/conference/allconf.yml", (route) =>
    route.fulfill({ body: CONFERENCES, contentType: "text/plain" }),
  );
  await page.goto("/?settings&onboarding-demo");
  await page.getByRole("button", { name: "Cat", exact: true }).click();
  const search = page.getByRole("combobox", {
    name: "Search CCFDDL conferences",
    exact: true,
  });
  const options = page.getByRole("option");
  const ranked = [
    "RSS 2027 (abstract)2026-12-01 23:59:59 UTC+0",
    "RSS 20272026-12-08 23:59:59 UTC+0",
    "RTAS 2027 (first round)2026-11-10 23:59:59 UTC+0",
    "REFSQ 2027 (second round)2026-11-12 23:59:59 UTC+0",
  ];
  for (const query of ["RSS", "RSS 2027"]) {
    await search.fill(query);
    await expect(options).toHaveText(ranked);
    await expect(
      page.getByText("Exact matches", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Fuzzy matches", { exact: true }),
    ).toBeVisible();
    await expect(options.first().locator("mark")).toHaveText(
      query === "RSS" ? ["RSS"] : ["RSS", "2027"],
    );
    await saveEvidence(page, {
      path: testInfo.outputPath(`${query}.png`),
      animations: "disabled",
    });
  }
  await search.fill("rs 2027");
  await expect(page.getByText("Exact matches", { exact: true })).toBeHidden();
  await expect(page.getByText("Fuzzy matches", { exact: true })).toBeVisible();
  await expect(options).toHaveText([
    ranked[2],
    ranked[3],
    ranked[0],
    ranked[1],
  ]);
  await search.fill("RSS 2027");
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(page.getByRole("listbox")).toBeHidden();
  await search.click();
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await search.fill("RSS 2027");
  await options.nth(1).click();
  await search.click();
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await search.fill("");
  await expect(options).toHaveCount(4);
  await expect(page.getByText("Exact matches", { exact: true })).toBeHidden();
  await expect(page.getByText("Fuzzy matches", { exact: true })).toBeHidden();
});

for (const failure of ["network", "missing-deadline"] as const) {
  test(`Welcome replaces a saved deadline with a readable fallback on ${failure}`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2026-11-03T00:00:00Z"));
    await page.setViewportSize({ width: 1120, height: 780 });
    await page.addInitScript(() => {
      localStorage.setItem(
        "catalex-onboarding",
        JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
      );
      localStorage.setItem(
        "catalex-settings",
        JSON.stringify({
          version: 24,
          state: {
            catDisplayMode: "ccfddl",
            catSelectedCcfddlDeadline: {
              id: "test-deadline",
              title: "SIGMOD",
              displayTitle: "SIGMOD 2027",
              deadline: "2027-12-01 23:59:59",
              deadlineIso: "2027-12-01T23:59:59.000Z",
              sourceTimezone: "UTC+0",
            },
          },
        }),
      );
    });
    let releaseRequest!: () => void;
    const ready = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    await page.route(
      "https://ccfddl.com/conference/allconf.yml",
      async (route) => {
        await ready;
        if (failure === "network") await route.abort("failed");
        else await route.fulfill({ body: "[]", contentType: "text/plain" });
      },
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.locator("#loading-screen").waitFor({ state: "detached" });
    await page.evaluate(() => document.fonts.ready);
    const cat = page.locator("[data-cat-companion]");
    await expect(cat).toContainText("SIGMOD");
    releaseRequest();
    await expect(cat).toContainText(/CCFDDL\s+unavailable/);
    const clipping = await cat.evaluate((element) => {
      const letters = [...element.querySelectorAll("span.inline-block")];
      const textTop = Math.min(
        ...letters.map((letter) => letter.getBoundingClientRect().top),
      );
      let clipTop = 0;
      for (
        let parent = element.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        if (
          ["hidden", "clip", "auto", "scroll"].includes(
            getComputedStyle(parent).overflowY,
          )
        ) {
          clipTop = Math.max(clipTop, parent.getBoundingClientRect().top);
        }
      }
      return { textTop, clipTop };
    });
    expect(clipping.textTop).toBeGreaterThanOrEqual(clipping.clipTop);

    if (failure === "network") {
      for (const text of [
        "CCFDDL unavailable",
        "Hello",
        "Welcome to my research workspace",
        "W".repeat(28),
        "欢迎来到我的研究空间祝你今天的论文写作顺利完成新的研究目标",
      ]) {
        await page.evaluate(async (customText) => {
          const { useSettingsStore } = await import(
            "/src/renderer/stores/settings-store.ts"
          );
          useSettingsStore.setState({
            catDisplayMode: "static",
            catStaticDisplay: "custom",
            catCustomText: customText,
          });
        }, text);
        await expect(cat).toContainText(
          text.length > 28 ? `${text.slice(0, 27)}...` : text,
        );
        await page.evaluate(() => document.fonts.ready);
        await expect
          .poll(async () => {
            const geometry = await cat.evaluate((element) => {
              const slot = element.firstElementChild!.getBoundingClientRect();
              const letters = [
                ...element.querySelectorAll("span.inline-block"),
              ].map((letter) => letter.getBoundingClientRect());
              return (
                letters.length > 0 &&
                letters.every(
                  (letter) =>
                    letter.top >= slot.top &&
                    letter.bottom <= slot.bottom &&
                    letter.left >= slot.left &&
                    letter.right <= slot.right,
                )
              );
            });
            return geometry;
          })
          .toBe(true);
      }
    }
  });
}
