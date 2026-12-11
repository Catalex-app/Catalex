import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "./desktop/core";
import { useDocumentStore } from "@/stores/document-store";
import { getMupdfClient } from "./mupdf/mupdf-client";
import type { StructuredTextData } from "./mupdf/types";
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
it("reads for the Reviewer's agent folder, not the source folder", async () => {
  useDocumentStore.setState({
    projectRole: "reviewer",
    agentProjectRoot: "/reviews/round/project",
  });
  try {
    await expect(readAgentPdf(request)).rejects.toThrow("stale_session");
    expect(invoke).not.toHaveBeenCalled();
    await expect(
      readAgentPdf({
        ...request,
        projectRoot: "/reviews/round/project",
        fingerprint: "b".repeat(40),
      }),
    ).rejects.toThrow("changed_pdf");
    expect(invoke).toHaveBeenCalledWith("desktop:pdf:open", {
      path: request.path,
    });
  } finally {
    useDocumentStore.setState({
      projectRole: "author",
      agentProjectRoot: undefined,
    });
  }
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

it.each([
  ["wrapped text", "The measured accuracy improves.", true],
  ["a word split at a line end", "The evaluation continues.", true],
  ["straight quotes", 'They called it "robust".', true],
  ["a paraphrase", "Their measurements became more accurate.", false],
])("checks %s on each requested page", async (_name, quote, found) => {
  const lines = [
    "The measured",
    "accuracy improves.",
    "The eval-",
    "uation continues.",
    "They called it “robust”.",
  ];
  const data: StructuredTextData = {
    blocks: [
      {
        type: "text",
        bbox: { x: 0, y: 0, w: 200, h: 100 },
        lines: lines.map((text, row) => {
          const y = row * 20;
          return {
            text,
            x: 0,
            y,
            wmode: 0,
            bbox: { x: 0, y, w: text.length * 5, h: 10 },
            font: {
              name: "Test",
              family: "Test",
              size: 10,
              weight: "normal",
              style: "normal",
            },
            chars: [...text].map((c, column) => {
              const x = column * 5;
              return {
                c,
                origin: { x, y },
                quad: [x, y, x + 5, y, x, y + 10, x + 5, y + 10],
              };
            }),
          };
        }),
      },
    ],
  };
  vi.mocked(getMupdfClient).mockReturnValue({
    openDocument: vi.fn().mockResolvedValue(42),
    countPages: vi.fn().mockResolvedValue(2),
    getAllPageSizes: vi.fn().mockResolvedValue([
      { width: 200, height: 100 },
      { width: 200, height: 100 },
    ]),
    getPageText: vi.fn(async (_document: number, index: number) =>
      index === 1 ? data : { blocks: [] },
    ),
    closeDocument: vi.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof getMupdfClient>);

  const result = await readAgentPdf({
    ...request,
    pages: [2, 1],
    checkPassage: quote,
  });
  expect(result).toEqual({
    fingerprint: request.fingerprint,
    pageCount: 2,
    pages: [
      { page: 2, text: lines.join("\n"), passageFound: found },
      { page: 1, text: "", passageFound: false },
    ],
    anchor: undefined,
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
