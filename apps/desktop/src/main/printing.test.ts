import type fs from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { deferred, reviewContext, testWindow } from "./__tests__/window";
import { createPrintController } from "./printing";
import type { NativeService } from "./service";

const name = 'Trace "one".md.backup';
const bytes = Buffer.from("%PDF-fixture");
function setup() {
  const win = testWindow();
  const contents = win.webContents;
  const page = { title: "Page" };
  // Execute the host's actual title script, including quoting and the old value.
  contents.executeJavaScript.mockImplementation(async (code) =>
    runInNewContext(code, { document: page }),
  );
  contents.getTitle.mockImplementation(() => page.title);
  contents.printToPDF.mockResolvedValue(bytes);
  const sender = {
    win,
    senderId: "reviewer-1",
    reviewer: reviewContext("/paper"),
  };
  const request = vi
    .fn<NativeService["request"]>()
    .mockResolvedValue({ result: [`${name}.md`, "markdown"] });
  const files = { check: vi.fn(async (_path: unknown) => "/checked.pdf") };
  const output = {
    writeFile: vi.fn<typeof fs.writeFile>().mockResolvedValue(undefined),
    rename: vi.fn<typeof fs.rename>().mockResolvedValue(undefined),
    rm: vi.fn<typeof fs.rm>().mockResolvedValue(undefined),
  };
  const printing = createPrintController({ request, files, output });
  return { ...printing, sender, win, contents, page, files, output, request };
}

afterEach(() => {
  vi.useRealTimers();
});

it("waits for Chromium to see the trace filename, then restores the independent page and window titles", async () => {
  vi.useFakeTimers();
  const { printReview, sender, request, win, contents, page } = setup();
  contents.getTitle.mockReturnValueOnce("Page").mockReturnValueOnce("Page");
  const pending = printReview(sender, "review-id");
  await vi.advanceTimersByTimeAsync(19);
  expect(request).toHaveBeenCalledWith("reviewer-1", "reviewer_rounds", {
    projectRoot: "/paper",
    expectedReviewId: "review-id",
    action: { type: "export", id: "review-id", trace: true },
  });
  expect(page.title).toBe(name);
  expect(win.setTitle.mock.calls).toEqual([[name]]);
  expect(contents.print).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(contents.print).toHaveBeenCalledExactlyOnceWith(
    { printBackground: true },
    expect.any(Function),
  );
  expect(page.title).toBe(name);
  contents.print.mock.calls[0][1]!(true, "");
  await expect(pending).resolves.toEqual({ result: null });
  expect(page.title).toBe("Page");
  expect(win.setTitle.mock.calls).toEqual([[name], ["Window"]]);
  expect(win.listenerCount("closed")).toBe(0);
  expect(contents.listenerCount("destroyed")).toBe(0);
});

it("limits polling when Chromium never reports the suggested title", async () => {
  vi.useFakeTimers();
  const { printReview, sender, contents } = setup();
  contents.getTitle.mockReturnValue("unchanged");
  const pending = printReview(sender, "review-id");
  await vi.advanceTimersByTimeAsync(499);
  expect(contents.print).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(contents.getTitle).toHaveBeenCalledTimes(50);
  contents.print.mock.calls[0][1]!(true, "");
  await pending;
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["Job CANCELLED by user", null],
  ["Printer offline", "Printer offline"],
  ["", "Print job failed"],
])("restores both titles after a negative print callback (%s)", async (reason, failure) => {
  const { printReview, sender, win, contents, page } = setup();
  contents.print.mockImplementation((_, callback) => callback!(false, reason!));
  const pending = printReview(sender, "review-id");
  if (failure) await expect(pending).rejects.toThrow(failure);
  else await expect(pending).resolves.toEqual({ result: null });
  expect(page.title).toBe("Page");
  expect(win.setTitle.mock.calls).toEqual([[name], ["Window"]]);
});

it("restores the live page without touching a destroyed window during printing", async () => {
  const { printReview, sender, win, contents, page } = setup();
  contents.print.mockImplementation((_, callback) => {
    win.isDestroyed.mockReturnValue(true);
    callback!(false, "Cancelled");
  });
  await expect(printReview(sender, "review-id")).resolves.toEqual({
    result: null,
  });
  expect(page.title).toBe("Page");
  expect(win.setTitle.mock.calls).toEqual([[name]]);
});

it("skips a destroyed page and preserves the original print error", async () => {
  const { printReview, sender, win, contents } = setup();
  contents.print.mockImplementation(() => {
    contents.isDestroyed.mockReturnValue(true);
    throw new Error("Print interrupted");
  });
  await expect(printReview(sender, "review-id")).rejects.toThrow(
    "Print interrupted",
  );
  expect(contents.executeJavaScript).toHaveBeenCalledOnce();
  expect(win.setTitle).toHaveBeenLastCalledWith("Window");
});

it.each([
  "window",
  "page",
])("restores the surviving title when the %s closes without a print callback", async (target) => {
  const { printReview, sender, win, contents, page } = setup();
  contents.print.mockImplementation(() => {
    if (target === "window") {
      win.isDestroyed.mockReturnValue(true);
      win.emit("closed");
    } else {
      contents.isDestroyed.mockReturnValue(true);
      contents.emit("destroyed");
    }
  });
  await expect(printReview(sender, "review-id")).rejects.toThrow(
    "window has closed",
  );
  expect(page.title).toBe(target === "window" ? "Page" : name);
  expect(win.setTitle.mock.calls).toEqual(
    target === "window" ? [[name]] : [[name], ["Window"]],
  );
  expect(win.listenerCount("closed")).toBe(0);
  expect(contents.listenerCount("destroyed")).toBe(0);
});

it("still restores the native title if the page goes away during restoration", async () => {
  const { printReview, sender, win, contents } = setup();
  contents.print.mockImplementation((_, callback) => {
    contents.executeJavaScript.mockImplementationOnce(() => {
      throw new Error("Page gone");
    });
    callback!(true, "");
  });
  await expect(printReview(sender, "review-id")).resolves.toEqual({
    result: null,
  });
  expect(win.setTitle).toHaveBeenLastCalledWith("Window");
});

it("prints without changing the page if lookup fails or there is no reviewer", async () => {
  const { printReview, sender, request, contents } = setup();
  request.mockResolvedValue({ error: "No trace" });
  contents.print.mockImplementation((_, callback) => callback!(true, ""));
  await printReview(sender, "review-id");
  await printReview({ ...sender, reviewer: undefined }, "review-id");
  await printReview(sender, undefined);
  expect(request).toHaveBeenCalledOnce();
  expect(contents.executeJavaScript).not.toHaveBeenCalled();
  expect(contents.print).toHaveBeenCalledTimes(3);
});

it("checks the destination, renders with the print CSS, then atomically publishes the complete bytes", async () => {
  const { exportMarkdownPdf, contents, files, output } = setup();
  const written = deferred();
  const writing = deferred();
  output.writeFile.mockImplementationOnce(() => {
    writing.resolve();
    return written.promise;
  });
  const pending = exportMarkdownPdf(contents, "requested");
  await writing.promise;
  expect(files.check).toHaveBeenCalledWith("requested");
  expect(files.check).toHaveBeenCalledBefore(contents.printToPDF);
  expect(contents.printToPDF).toHaveBeenCalledWith({
    pageSize: "A4",
    printBackground: true,
    preferCSSPageSize: true,
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  });
  const [temporary, data] = output.writeFile.mock.calls[0];
  expect(temporary).toMatch(/^\/checked\.pdf\.[a-f\d-]{36}\.tmp$/);
  expect(data).toEqual(bytes);
  expect(output.rename).not.toHaveBeenCalled();
  expect(output.rm).not.toHaveBeenCalled();
  written.resolve();
  await expect(pending).resolves.toEqual({ result: true });
  expect(output.rename).toHaveBeenCalledWith(temporary, "/checked.pdf");
  expect(output.rm).toHaveBeenCalledWith(temporary, { force: true });
  expect(output.rename).toHaveBeenCalledBefore(output.rm);
});

it.each([
  "writeFile",
  "rename",
] as const)("cleans up the temporary PDF after %s fails without masking the cause", async (operation) => {
  const { exportMarkdownPdf, contents, output } = setup();
  output[operation].mockRejectedValueOnce(new Error("disk full"));
  output.rm.mockRejectedValueOnce(new Error("cleanup failed"));
  await expect(exportMarkdownPdf(contents, "out")).rejects.toThrow("disk full");
  const [temporary] = output.writeFile.mock.calls[0];
  expect(output.rm).toHaveBeenCalledWith(temporary, { force: true });
  if (operation === "writeFile") expect(output.rename).not.toHaveBeenCalled();
});

it("never renders an ungranted destination or publishes a failed render", async () => {
  const { exportMarkdownPdf, contents, files, output } = setup();
  files.check.mockRejectedValueOnce(new Error("denied"));
  await expect(exportMarkdownPdf(contents, "out")).rejects.toThrow("denied");
  expect(contents.printToPDF).not.toHaveBeenCalled();
  contents.printToPDF.mockRejectedValueOnce(new Error("render failed"));
  await expect(exportMarkdownPdf(contents, "out")).rejects.toThrow(
    "render failed",
  );
  expect(output.writeFile).not.toHaveBeenCalled();
  expect(output.rename).not.toHaveBeenCalled();
  expect(output.rm).not.toHaveBeenCalled();
});
