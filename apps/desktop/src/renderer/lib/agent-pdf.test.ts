import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "./desktop/core";
import { useDocumentStore } from "@/stores/document-store";
import { getMupdfClient } from "./mupdf/mupdf-client";
import { readAgentPdf } from "./agent-pdf";

vi.mock("./mupdf/mupdf-client", async () => ({
  ...(await vi.importActual<typeof import("./mupdf/mupdf-client")>(
    "./mupdf/mupdf-client",
  )),
  getMupdfClient: vi.fn(),
}));
const request = {
  requestId: "request",
  projectRoot: "/project",
  path: "/project/paper.pdf",
  fingerprint: "a".repeat(40),
  pages: [1],
};
beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(getMupdfClient).mockReset();
  useDocumentStore.setState({ projectRoot: "/project" });
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "desktop:pdf:open"
      ? { kind: "file", id: "owned", fingerprint: request.fingerprint }
      : undefined,
  );
});
it("does not read another project or an outdated binary and releases stale snapshots", async () => {
  await expect(
    readAgentPdf({ ...request, projectRoot: "/other" }),
  ).rejects.toThrow("stale_session");
  expect(invoke).not.toHaveBeenCalled();
  await expect(
    readAgentPdf({ ...request, fingerprint: "b".repeat(40) }),
  ).rejects.toThrow("changed_pdf");
  expect(getMupdfClient).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith("desktop:pdf:release", {
    id: "owned",
  });
});
it("releases its snapshot if the worker cannot start", async () => {
  vi.mocked(getMupdfClient).mockImplementation(() => {
    throw new Error("worker failed");
  });
  await expect(readAgentPdf(request)).rejects.toThrow("worker failed");
  expect(invoke).toHaveBeenLastCalledWith("desktop:pdf:release", {
    id: "owned",
  });
});
it("closes the private document and snapshot when page extraction fails", async () => {
  const closeDocument = vi.fn().mockResolvedValue(undefined);
  vi.mocked(getMupdfClient).mockReturnValue({
    openDocument: vi.fn().mockResolvedValue(42),
    countPages: vi.fn().mockResolvedValue(1),
    getPageText: vi.fn().mockRejectedValue(new Error("bad page")),
    closeDocument,
  } as unknown as ReturnType<typeof getMupdfClient>);
  await expect(readAgentPdf(request)).rejects.toThrow("bad page");
  expect(closeDocument).toHaveBeenCalledWith(42);
  expect(invoke).toHaveBeenLastCalledWith("desktop:pdf:release", {
    id: "owned",
  });
});

it("renders the requested pages in order without extracting text", async () => {
  const png = new Uint8Array(24);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = new DataView(png.buffer);
  header.setUint32(16, 1800);
  header.setUint32(20, 2400);
  const renderThumbnail = vi.fn().mockResolvedValue(png.buffer);
  const getPageText = vi.fn();
  const closeDocument = vi.fn().mockResolvedValue(undefined);
  vi.mocked(getMupdfClient).mockReturnValue({
    openDocument: vi.fn().mockResolvedValue(42),
    countPages: vi.fn().mockResolvedValue(3),
    renderThumbnail,
    getPageText,
    closeDocument,
  } as unknown as ReturnType<typeof getMupdfClient>);
  const result = await readAgentPdf({
    ...request,
    pages: [3, 1],
    targetWidth: 900,
  });
  expect(result).toEqual({
    fingerprint: request.fingerprint,
    pageCount: 3,
    renderedPages: [3, 1].map((page) => ({
      page,
      width: 1800,
      height: 2400,
      imageDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    })),
  });
  expect(renderThumbnail.mock.calls).toEqual([
    [42, 2, 900],
    [42, 0, 900],
  ]);
  expect(getPageText).not.toHaveBeenCalled();
  expect(closeDocument).toHaveBeenCalledWith(42);
  expect(invoke).toHaveBeenLastCalledWith("desktop:pdf:release", {
    id: "owned",
  });
});
