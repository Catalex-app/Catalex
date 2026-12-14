import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { demoSourceMap } from "../dev/demo-synctex";

// Built with pdflatex -synctex=1 on each source named main.tex.
// scroll-figures has numbered pages and 24 floats, including displaced figures.
// Input paths were stripped. CI needs no TeX installation.
function fixture(paper: string, name: string) {
  return gunzipSync(
    readFileSync(new URL(`./fixtures/${paper}${name}.gz`, import.meta.url)),
  );
}

const plainSource = String.raw`\documentclass{article}
\pagestyle{empty}
\begin{document}
${Array.from({ length: 160 }, (_, i) => String.raw`Reading position ${String(i + 1).padStart(3, "0")} along the path.\par`).join("\n")}
\begin{figure}[h]
\centering\rule{4cm}{1cm}
\caption{Distance along the path}
\end{figure}
\end{document}
`;

for (const [paper, pages] of [
  ["comment-workspace", 4],
  ["scroll-figures", 16],
] as const)
  test(`Author streams real SyncTeX without fallback or workspace renders (${pages} pages)`, async ({
    page,
  }) => {
    const pdf = fixture(paper, ".pdf").toString("base64");
    const sourceMap = demoSourceMap(
      fixture(paper, "-synctex").toString(),
      "sample.tex",
    );
    await page.route("**/__demo/compile", (route) =>
      route.fulfill({ json: { pdf, sourceMap } }),
    );
    await page.route("**/workspace-layout.tsx*", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "function ProjectWorkspaceLayout() {",
        "$& window.workspaceRenders = (window.workspaceRenders ?? 0) + 1;",
      );
      await route.fulfill({ response, body });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?debug=comment-workspace&pdf");
    await expect(page.locator(".mupdf-page")).toHaveCount(pages);
    await page.evaluate(
      async (source) => {
        const path = "/src/renderer/stores/document-store.ts";
        const { useDocumentStore } = await import(path);
        useDocumentStore.getState().updateFileContent("sample.tex", source);
      },
      pages === 16 ? fixture(paper, ".tex").toString() : plainSource,
    );
    await page.getByRole("button", { name: "Recompile", exact: true }).click();
    await page.waitForTimeout(1500);
    for (const driver of ["editor", "pdf"]) {
      const result = await page.evaluate(
        async ({ driver, pages }) => {
          const path = "/src/renderer/lib/coalesced-scroll-task.ts";
          const { CoalescedScrollTask } = await import(path);
          const prototype = CoalescedScrollTask.prototype;
          const push = prototype.push;
          let fallback = 0;
          prototype.push = function (value: unknown) {
            fallback++;
            return push.call(this, value);
          };
          const editor = document.querySelector<HTMLElement>(".cm-scroller")!;
          const pdf = document.querySelector<HTMLElement>(
            '[data-testid="pdf-scroll-container"]',
          )!;
          const [leader, follower] =
            driver === "editor" ? [editor, pdf] : [pdf, editor];
          const renders = () =>
            (window as Window & { workspaceRenders: number }).workspaceRenders;
          leader.dispatchEvent(
            new WheelEvent("wheel", { deltaY: 4, bubbles: true }),
          );
          leader.scrollTop = driver === "editor" ? 780 : 500;
          await new Promise((r) => setTimeout(r, 550));
          const before = renders();
          const positions = [follower.scrollTop];
          for (let i = 0; i < 62; i++) {
            if (i < 60) leader.scrollTop += pages === 16 ? 20 : 4;
            await new Promise(requestAnimationFrame);
            positions.push(follower.scrollTop);
          }
          const moved = positions
            .slice(0, 60)
            .filter(
              (top, i) => top !== positions[i + 1] || top !== positions[i + 2],
            ).length;
          const renderCount = renders() - before;
          const edgeDistances = [];
          for (const bottom of [false, true]) {
            const distance = () =>
              bottom
                ? follower.scrollHeight -
                  follower.clientHeight -
                  follower.scrollTop
                : follower.scrollTop;
            leader.scrollTop = bottom ? leader.scrollHeight : 0;
            await new Promise((r) => setTimeout(r, 180));
            const edge = distance();
            leader.scrollTop += bottom ? -4 : 4;
            await new Promise((r) => setTimeout(r, 140));
            edgeDistances.push({ edge, near: distance() });
          }
          prototype.push = push;
          return {
            moved,
            before,
            edgeDistances,
            renders: renderCount,
            fallback,
            backwards: positions.some(
              (top, i) => i > 0 && top < positions[i - 1],
            ),
          };
        },
        { driver, pages },
      );
      for (const { edge, near } of result.edgeDistances) {
        expect(Math.abs(edge), driver).toBeLessThanOrEqual(2);
        expect(near, driver).toBeLessThan(100);
      }
      expect(result.fallback, driver).toBe(0);
      expect(result.backwards, driver).toBe(false);
      expect(result.before).toBeGreaterThan(0);
      expect(result.renders, driver).toBe(0);
      expect(result.moved, driver).toBeGreaterThanOrEqual(57);
    }
  });
