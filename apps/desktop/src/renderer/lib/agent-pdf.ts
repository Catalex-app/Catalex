import type { PdfFileSource } from "./mupdf/pdf-source";
import { invoke } from "./desktop/core";
import { getMupdfClient } from "./mupdf/mupdf-client";
import { locatePdfCommentPassage } from "./mupdf/pdf-comment-passage";
import { locatePdfQuote } from "./reviewer-evidence";
import { agentProjectRoot } from "./agent-runtime-project";
import { useDocumentStore } from "@/stores/document-store";

export interface AgentPdfRequest {
  requestId: string;
  projectRoot: string;
  path: string;
  fingerprint: string;
  pages: number[];
  passage?: string;
  checkPassage?: string;
  targetWidth?: number;
}

export const MAX_PDF_IMAGE_DATA_URL_BYTES = 8 * 1024 * 1024;

function pngDimensions(pngBytes: Uint8Array): {
  width: number;
  height: number;
} {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (
    pngBytes.byteLength < 24 ||
    signature.some((byte, index) => pngBytes[index] !== byte)
  ) {
    throw new Error("MuPDF returned an invalid PNG image");
  }
  const view = new DataView(
    pngBytes.buffer,
    pngBytes.byteOffset,
    pngBytes.byteLength,
  );
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) {
    throw new Error("MuPDF returned an empty PNG image");
  }
  return { width, height };
}

function pngDataUrl(pngBytes: Uint8Array): string {
  const chunks: string[] = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < pngBytes.byteLength; offset += chunkSize) {
    chunks.push(
      String.fromCharCode(
        ...pngBytes.subarray(
          offset,
          Math.min(offset + chunkSize, pngBytes.length),
        ),
      ),
    );
  }
  return `data:image/png;base64,${btoa(chunks.join(""))}`;
}

export async function extractAgentPdfPageText(
  client: ReturnType<typeof getMupdfClient>,
  docId: number,
  page: number,
) {
  const data = await client.getPageText(docId, page - 1);
  const text = data.blocks
    .map((block) => block.lines.map((line) => line.text).join("\n"))
    .join("\n\n");
  if (new TextEncoder().encode(text).length > 80_000)
    throw new Error(
      "page_too_large: extracted page text exceeds the tool limit",
    );
  return { data, text };
}

export async function renderAgentPdfPage(
  client: ReturnType<typeof getMupdfClient>,
  document: number,
  page: number,
  targetWidth: number,
) {
  const png = new Uint8Array(
    await client.renderThumbnail(document, page - 1, targetWidth),
  );
  return { page, ...pngDimensions(png), imageDataUrl: pngDataUrl(png) };
}

/** Uses a private immutable document handle, without changing the visible PDF. */
export async function readAgentPdf(request: AgentPdfRequest) {
  if (agentProjectRoot(useDocumentStore.getState()) !== request.projectRoot)
    throw new Error("stale_session: project changed");
  const source = await invoke<PdfFileSource>("desktop:pdf:open", {
    path: request.path,
  });
  let client: ReturnType<typeof getMupdfClient> | undefined;
  let document: number | undefined;
  try {
    if (source.fingerprint !== request.fingerprint)
      throw new Error("changed_pdf: read the current PDF again");
    client = getMupdfClient();
    document = await client.openDocument(source);
    const pageCount = await client.countPages(document);
    const quote = request.checkPassage;
    const pageSizes =
      quote === undefined ? undefined : await client.getAllPageSizes(document);
    const pages = [];
    const renderedPages = [];
    let anchor;
    for (const page of request.pages) {
      if (!Number.isInteger(page) || page < 1 || page > pageCount)
        throw new Error(`invalid_page: PDF has ${pageCount} pages`);
      if (request.targetWidth !== undefined) {
        const rendered = await renderAgentPdfPage(
          client,
          document,
          page,
          request.targetWidth,
        );
        if (rendered.imageDataUrl.length > MAX_PDF_IMAGE_DATA_URL_BYTES)
          throw new Error(
            `image_too_large: page ${page} exceeds the tool limit`,
          );
        renderedPages.push(rendered);
        continue;
      }
      const { data, text } = await extractAgentPdfPageText(
        client,
        document,
        page,
      );
      const result: { page: number; text: string; passageFound?: boolean } = {
        page,
        text,
      };
      if (quote !== undefined) {
        const size = pageSizes?.[page - 1];
        result.passageFound =
          size !== undefined && locatePdfQuote(data, size, quote) !== null;
      }
      pages.push(result);
      if (request.passage !== undefined) {
        anchor = {
          fingerprint: request.fingerprint,
          text: request.passage,
          regions: locatePdfCommentPassage(data, page, request.passage),
        };
      }
    }
    if (agentProjectRoot(useDocumentStore.getState()) !== request.projectRoot)
      throw new Error("stale_session: project changed");
    const identity = { fingerprint: request.fingerprint, pageCount };
    return request.targetWidth === undefined
      ? { ...identity, pages, anchor }
      : { ...identity, renderedPages };
  } finally {
    if (document !== undefined && client)
      await client.closeDocument(document).catch(() => {});
    await invoke("desktop:pdf:release", { id: source.id }).catch(() => {});
  }
}
