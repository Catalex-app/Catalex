import { expect, type Locator, type Page } from "@playwright/test";
import { waitForLayout } from "./workspace-layout";

// Sample after layout, ResizeObserver and scroll corrections have all taken effect.
export async function settleScroller(scroller: Locator) {
  await expect
    .poll(() =>
      scroller.evaluate(async (el) => {
        const measure = () => {
          const content = el
            .querySelector(".mupdf-page, .cm-content")!
            .getBoundingClientRect();
          return [
            el.clientWidth,
            el.clientHeight,
            el.scrollTop,
            el.scrollHeight,
            content.width,
            content.height,
          ].join(",");
        };
        const before = measure();
        // The PDF viewer releases the reading anchor after three stable frames.
        for (let frame = 0; frame < 3; frame++) {
          await new Promise(requestAnimationFrame);
          if (before !== measure()) return false;
        }
        return !el
          .getAnimations({ subtree: true })
          .some(
            (animation) =>
              animation instanceof CSSTransition &&
              animation.playState === "running",
          );
      }),
    )
    .toBe(true);
}

export async function settleLayout(
  page: Page,
  scroller = page.getByTestId("pdf-scroll-container"),
) {
  await waitForLayout(page);
  await settleScroller(scroller);
}

export async function openStandalonePdf(page: Page) {
  await page.goto("/?debug=comment-workspace&pdf");
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible({
    timeout: 30_000,
  });
  // Reuse the compiled fixture bytes as a standalone project file.
  await page.evaluate(async () => {
    const { useDocumentStore: doc, getPdfBytes } = await import(
      /* @vite-ignore */ "/src/renderer/stores/document-store.ts"
    );
    const bytes = getPdfBytes("sample.tex");
    const host = (window as any).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = (command: string, args: any, ...rest: any[]) =>
      command === "plugin:fs|read_file" && args.path.endsWith("/paper.pdf")
        ? Promise.resolve(bytes)
        : invoke(command, args, ...rest);
    const file = {
      ...doc.getState().files.find((file: any) => file.id === "sample.tex"),
      id: "paper.pdf",
      name: "paper.pdf",
      relativePath: "paper.pdf",
      absolutePath: "/demo/paper.pdf",
      type: "pdf",
      content: "",
    };
    doc.setState({ files: [...doc.getState().files, file] });
    doc.getState().setActiveFile(file.id);
  });
  await expect(page.getByTestId("pdf-scroll-container")).toHaveCount(1);
  await expect(page.locator(".mupdf-text-layer").first()).toBeVisible();
  await settleLayout(page);
}
