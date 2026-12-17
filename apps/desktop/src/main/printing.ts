import fs from "node:fs/promises";
import type { FileAccess } from "./file-access";
import type { NativeService, Reply } from "./service";
import type { WindowSender } from "./window-projects";

interface PrintDependencies {
  request: NativeService["request"];
  files: Pick<FileAccess, "check">;
  output?: Pick<typeof fs, "writeFile" | "rename" | "rm">;
}

export function createPrintController({
  request,
  files,
  output = fs,
}: PrintDependencies) {
  async function printReview(
    { win, senderId, reviewer }: WindowSender,
    expectedReviewId: unknown,
  ) {
    const contents = win.webContents;
    // Save as PDF uses the page and native window titles for its suggested name.
    let name: string | undefined;
    if (reviewer && typeof expectedReviewId === "string") {
      const loaded = await request(senderId, "reviewer_rounds", {
        projectRoot: reviewer.projectRoot,
        expectedReviewId,
        action: { type: "export", id: expectedReviewId, trace: true },
      });
      if (!("error" in loaded))
        name = String((loaded.result as unknown[])[0]).replace(/\.md$/, "");
    }
    const windowTitle = win.getTitle();
    const setTitle = async (title: string): Promise<string> =>
      contents.executeJavaScript(
        `(() => { const old = document.title; document.title = ${JSON.stringify(title)}; return old; })()`,
      );
    let previous: string | undefined;
    let closed: (() => void) | undefined;
    try {
      if (name) {
        previous = await setTitle(name);
        if (win.isDestroyed()) throw new Error("The window has closed.");
        win.setTitle(name);
        // Chromium reports the new page title to the main process asynchronously.
        for (
          let tries = 0;
          tries < 50 && contents.getTitle() !== name;
          tries++
        ) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          if (win.isDestroyed() || contents.isDestroyed())
            throw new Error("The window has closed.");
        }
      }
      return await new Promise<Reply>((resolve, reject) => {
        // Closing a print preview can destroy the page without a print callback.
        closed = () => reject(new Error("The window has closed."));
        win.once("closed", closed);
        contents.once("destroyed", closed);
        contents.print({ printBackground: true }, (success, reason) => {
          if (success || /cancel/i.test(reason ?? ""))
            resolve({ result: null });
          else reject(new Error(reason || "Print job failed"));
        });
      });
    } finally {
      if (closed) {
        win.removeListener("closed", closed);
        contents.removeListener("destroyed", closed);
      }
      if (previous !== undefined && !contents.isDestroyed())
        await setTitle(previous).catch(() => {});
      if (!win.isDestroyed()) win.setTitle(windowTitle);
    }
  }

  async function exportMarkdownPdf(
    contents: Pick<Electron.WebContents, "printToPDF">,
    filePath: unknown,
  ) {
    const destination = await files.check(filePath);
    const bytes = await contents.printToPDF({
      pageSize: "A4",
      printBackground: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      preferCSSPageSize: true,
    });
    const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
    try {
      await output.writeFile(temporary, bytes);
      await output.rename(temporary, destination);
    } finally {
      await output.rm(temporary, { force: true }).catch(() => {});
    }
    return { result: true };
  }

  return { printReview, exportMarkdownPdf };
}
