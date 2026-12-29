import { ASSET_PROTOCOL } from "../../../branding";
import type { PdfFileSource } from "./pdf-source";
import type { PreviewSearchQuery } from "../preview-search";
import type { Rect } from "./types";
import type {
  StructuredTextData,
  LinkData,
  PageSize,
  PdfOutlineItem,
  PageRasterRegion,
  WorkerResponse,
} from "./types";
import { createLogger } from "@/lib/debug/logger";

const log = createLogger("mupdf-worker");

export interface MupdfClient {
  openDocument(
    buffer: ArrayBuffer | PdfFileSource,
    magic?: string,
  ): Promise<number>;
  closeDocument(docId: number): Promise<void>;
  countPages(docId: number): Promise<number>;
  getPageSize(docId: number, pageIndex: number): Promise<PageSize>;
  getAllPageSizes(docId: number): Promise<PageSize[]>;
  getOutline(docId: number): Promise<PdfOutlineItem[]>;
  drawPage(
    docId: number,
    pageIndex: number,
    dpi: number,
    signal?: AbortSignal,
  ): Promise<ImageBitmap>;
  drawPageRegion(
    docId: number,
    pageIndex: number,
    region: PageRasterRegion,
    signal?: AbortSignal,
  ): Promise<ImageBitmap>;
  getPageText(docId: number, pageIndex: number): Promise<StructuredTextData>;
  searchPage(
    docId: number,
    pageIndex: number,
    query: PreviewSearchQuery,
  ): Promise<Rect[][]>;
  getPageLinks(docId: number, pageIndex: number): Promise<LinkData[]>;
  renderThumbnail(
    docId: number,
    pageIndex: number,
    targetWidth: number,
  ): Promise<ArrayBuffer>;
  resetDocuments(): Promise<void>;
  destroy(): void;
}

type PendingRequest = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
};

const pdfPrefix = `${ASSET_PROTOCOL}://pdf/`;

async function revokeLease(url: string): Promise<void> {
  if (typeof fetch !== "function") return;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, { method: "DELETE" });
      if (response.ok || response.status === 404) return;
    } catch {
      // Retry once. Window cleanup covers persistent transport failures.
    }
  }
}

function createClient(): MupdfClient {
  const worker = new Worker(new URL("./mupdf-worker.ts", import.meta.url), {
    type: "module",
  });

  const pending = new Map<number, PendingRequest>();
  // The worker closes streams synchronously. Keep ownership until its reply
  // so termination can revoke even a lease mid-open or mid-close.
  const pendingLeases = new Map<number, string>();
  const leaseByDocId = new Map<number, string>();
  const closingLeases = new Set<string>();
  let resetEpoch = 0;
  let nextId = 1;
  let inFlight: number | null = null;
  let workTimer: ReturnType<typeof setTimeout> | undefined;
  let initialized = false;
  const queue: Array<{ id: number; send: () => void }> = [];
  function pump() {
    if (failed || !initialized || inFlight !== null) return;
    while (queue.length) {
      const next = queue.shift()!;
      if (!pending.has(next.id)) continue;
      inFlight = next.id;
      workTimer = setTimeout(
        () => failWorker(new Error("MuPDF worker job timed out")),
        30_000,
      );
      next.send();
      return;
    }
  }
  let resolveReady!: () => void;
  let failedError: Error | null = null;
  let failed = false;

  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  function failWorker(error: Error): void {
    if (failed) return;
    failed = true;
    failedError = error;
    for (const [id, request] of pending) {
      pending.delete(id);
      request.reject(error);
    }
    queue.length = 0;
    clearTimeout(workTimer);
    worker.terminate();
    const leases = new Set([
      ...pendingLeases.values(),
      ...leaseByDocId.values(),
      ...closingLeases,
    ]);
    pendingLeases.clear();
    leaseByDocId.clear();
    closingLeases.clear();
    for (const url of leases) void revokeLease(url);
    if (instance === client) {
      instance = null;
      clientRevision++;
    }
  }

  worker.onmessage = (event: MessageEvent) => {
    if (failed) return;
    const data = event.data as WorkerResponse;
    const [type, id, payload] = data;

    if (type === "INIT") {
      log.info("Worker initialized");
      initialized = true;
      resolveReady();
      pump();
      return;
    }

    if (inFlight === id) {
      inFlight = null;
      clearTimeout(workTimer);
    }
    const request = pending.get(id);
    if (!request) {
      // Executing renders can finish after cancellation. Nobody will consume
      // their transferred pixels, so release them here.
      if (typeof ImageBitmap !== "undefined" && payload instanceof ImageBitmap)
        payload.close();
      pump();
      return;
    }
    pending.delete(id);

    if (type === "RESULT") {
      request.resolve(payload);
    } else if (type === "ERROR") {
      const err = payload as { name: string; message: string };
      request.reject(new Error(`${err.name}: ${err.message}`));
    }
    pump();
  };

  worker.onerror = (event) => {
    log.error("Worker fatal error", { message: event.message });
    failWorker(new Error(`MuPDF worker failed: ${event.message}`));
  };

  const CALL_TIMEOUT_MS = 30_000;

  function request(
    method: string,
    args: unknown[],
    {
      signal,
      opening,
      closing,
    }: {
      signal?: AbortSignal;
      opening?: string;
      closing?: string[];
    } = {},
  ): Promise<any> {
    if (failedError) return Promise.reject(failedError);
    if (signal?.aborted)
      return Promise.reject(
        new DOMException("Superseded PDF render", "AbortError"),
      );

    return new Promise((resolve, reject) => {
      const id = nextId++;
      if (opening) pendingLeases.set(id, opening);
      const abort = () => {
        pending
          .get(id)
          ?.reject(new DOMException("Superseded PDF render", "AbortError"));
        pending.delete(id);
        const queued = queue.findIndex((request) => request.id === id);
        if (queued >= 0) queue.splice(queued, 1);
        // An executing job still owns the worker slot until its reply arrives.
      };

      const timer = setTimeout(() => {
        const request = pending.get(id);
        if (!request) return;
        const error = new Error(
          `MuPDF worker timeout: ${method} took longer than ${CALL_TIMEOUT_MS}ms`,
        );
        if (inFlight === id) failWorker(error);
        else {
          pending.delete(id);
          request.reject(error);
        }
      }, CALL_TIMEOUT_MS);

      pending.set(id, {
        resolve: (value: any) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          // Update ownership in the worker message handler, before any awaiter runs.
          if (opening && pendingLeases.delete(id))
            leaseByDocId.set(value, opening);
          if (closing) for (const url of closing) closingLeases.delete(url);
          resolve(value);
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          // A reset takes over cancelled work. Worker failure sweeps all leases.
          if (!failed && opening && pendingLeases.delete(id))
            void revokeLease(opening);
          // A failed close can leave the worker reading from the stream.
          if (!failed && closing?.length && error.name !== "AbortError")
            failWorker(error);
          reject(error);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });

      ready.then(() => {
        if (!pending.has(id)) return;
        if (failedError) {
          pending.get(id)?.reject(failedError);
          pending.delete(id);
          return;
        }
        queue.push({
          id,
          send: () => {
            try {
              const transferables: Transferable[] = [];
              for (const arg of args) {
                if (arg instanceof ArrayBuffer) {
                  transferables.push(arg);
                }
              }

              worker.postMessage([method, id, args], {
                transfer: transferables,
              });
            } catch (err) {
              const request = pending.get(id);
              if (!request) return;
              pending.delete(id);
              // Only a reset can hand off leases with an AbortError.
              request.reject(
                err instanceof Error && err.name !== "AbortError"
                  ? err
                  : new Error(String(err)),
              );
              inFlight = null;
              clearTimeout(workTimer);
              pump();
            }
          },
        });
        pump();
      });
    });
  }

  function call(method: string, ...args: unknown[]): Promise<any> {
    return request(method, args);
  }

  const client: MupdfClient = {
    async openDocument(buffer, magic = "application/pdf") {
      // A pop-out can receive an ArrayBuffer from its opener's realm.
      if (!("kind" in buffer)) return call("openDocument", buffer, magic);
      if (failedError) throw failedError;
      if (!Number.isSafeInteger(buffer.byteLength) || buffer.byteLength < 5)
        throw new Error("Invalid PDF size");
      if (
        !buffer.url.startsWith(pdfPrefix) ||
        !/^[a-f0-9-]+$/.test(buffer.url.slice(pdfPrefix.length))
      )
        throw new Error("Invalid PDF source");

      const epoch = resetEpoch;
      const response = await fetch(`${buffer.url}/lease`, { method: "POST" });
      if (!response.ok)
        throw new Error(`PDF lease request failed (${response.status})`);
      const lease = await response.text();
      if (!/^[a-f0-9-]+$/.test(lease)) throw new Error("Invalid PDF lease");
      const leaseUrl = pdfPrefix + lease;
      if (failedError || epoch !== resetEpoch) {
        void revokeLease(leaseUrl);
        throw (
          failedError ?? new DOMException("Superseded PDF work", "AbortError")
        );
      }
      return request("openDocument", [{ ...buffer, leaseUrl }, magic], {
        opening: leaseUrl,
      });
    },
    async closeDocument(docId) {
      const url = leaseByDocId.get(docId);
      if (!url) return call("closeDocument", docId);
      leaseByDocId.delete(docId);
      closingLeases.add(url);
      await request("closeDocument", [docId], { closing: [url] });
      await revokeLease(url);
    },
    countPages: (docId) => call("countPages", docId),
    getPageSize: (docId, pageIndex) => call("getPageSize", docId, pageIndex),
    getAllPageSizes: (docId) => call("getAllPageSizes", docId),
    getOutline: (docId) => call("getOutline", docId),
    drawPage: (docId, pageIndex, dpi, signal) =>
      request("drawPage", [docId, pageIndex, dpi], { signal }),
    drawPageRegion: (docId, pageIndex, region, signal) =>
      request("drawPageRegion", [docId, pageIndex, region], { signal }),
    getPageText: (docId, pageIndex) => call("getPageText", docId, pageIndex),
    searchPage: (docId, pageIndex, query) =>
      call("searchPage", docId, pageIndex, query),
    getPageLinks: (docId, pageIndex) => call("getPageLinks", docId, pageIndex),
    renderThumbnail: (docId, pageIndex, targetWidth) =>
      call("renderThumbnail", docId, pageIndex, targetWidth),
    async resetDocuments() {
      resetEpoch++;
      const unsent: string[] = [];
      for (const url of leaseByDocId.values()) closingLeases.add(url);
      for (const [id, url] of pendingLeases) {
        if (id === inFlight) closingLeases.add(url);
        else unsent.push(url); // An unsent open has no stream for the worker to close.
      }
      const closing = [...closingLeases];
      pendingLeases.clear();
      leaseByDocId.clear();
      const error = new Error("Superseded PDF work");
      error.name = "AbortError";
      for (const request of pending.values()) request.reject(error);
      pending.clear();
      queue.length = 0;
      // Only the currently executing job can still be in the worker. Its reply
      // releases the slot; reset runs before any requests for the new PDF.
      const unsentDeletes = unsent.map(revokeLease);
      await request("resetDocuments", [], { closing });
      await Promise.all([...unsentDeletes, ...closing.map(revokeLease)]);
    },
    destroy: () => {
      failWorker(new Error("MuPDF worker was destroyed"));
    },
  };

  return client;
}

let instance: MupdfClient | null = null;
let clientRevision = 0;

export function getMupdfClientRevision(): number {
  return clientRevision;
}

export function getMupdfClient(): MupdfClient {
  if (!instance) {
    clientRevision++;
    instance = createClient();
  }
  return instance;
}

/** Terminate the current worker and clear the singleton, forcing recreation on next use. */
export function resetMupdfClient(): void {
  if (instance) {
    instance.destroy();
    instance = null;
  } else {
    clientRevision++;
  }
}

/** Release document leases, then the worker's WASM memory on project close. */
export async function closeMupdfClient(): Promise<void> {
  const client = instance;
  if (!client) return;
  // A new project can open while the old worker finishes releasing its files.
  instance = null;
  clientRevision++;
  try {
    await client.resetDocuments();
  } finally {
    client.destroy();
  }
}
