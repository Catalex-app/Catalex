import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { ASSET_PROTOCOL } from "../../../branding";
import { PdfSnapshots } from "../../../main/pdf-snapshots";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  closeMupdfClient,
  getMupdfClient,
  resetMupdfClient,
  getMupdfClientRevision,
} from "@/lib/mupdf/mupdf-client";
import {
  prepareForNewPdfRevision,
  getCachedDocument,
  getOrOpenDocument,
  clearDocCache,
} from "@/lib/mupdf/pdf-doc-cache";

class TestWorker {
  static instances: TestWorker[] = [];

  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  messages: unknown[] = [];
  terminated = false;

  constructor() {
    TestWorker.instances.push(this);
  }

  postMessage(message: unknown): void {
    this.messages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  init(): void {
    this.onmessage?.({ data: ["INIT", 0, []] } as MessageEvent);
  }

  resolveMessage(index: number, payload: unknown): void {
    const message = this.messages[index] as [string, number, unknown[]];
    this.onmessage?.({ data: ["RESULT", message[1], payload] } as MessageEvent);
  }

  fail(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }

  static latest(): TestWorker {
    const worker = TestWorker.instances[TestWorker.instances.length - 1];
    if (!worker) throw new Error("Expected a worker instance");
    return worker;
  }
}

async function waitForMessages(
  worker: TestWorker,
  count: number,
): Promise<void> {
  for (let i = 0; i < 20; i++) {
    if (worker.messages.length >= count) return;
    await Promise.resolve();
  }
  throw new Error(`Expected ${count} worker messages`);
}

async function waitForWorker(): Promise<TestWorker> {
  for (let i = 0; i < 20; i++) {
    const worker = TestWorker.instances[TestWorker.instances.length - 1];
    if (worker) return worker;
    await Promise.resolve();
  }
  throw new Error("Expected a worker instance");
}

const pdfPrefix = `${ASSET_PROTOCOL}://pdf/`;
const file = {
  kind: "file",
  id: "abc",
  url: `${pdfPrefix}abc`,
  byteLength: 123,
} as const;

function setupLeases(initialize = true) {
  let nextLease = 1;
  const fetch = vi.fn(
    async (_url: string, { method }: RequestInit) =>
      new Response(method === "POST" ? String(nextLease++) : null),
  );
  vi.stubGlobal("fetch", fetch);
  const client = getMupdfClient();
  const worker = TestWorker.latest();
  if (initialize) worker.init();
  const deleted = () =>
    fetch.mock.calls
      .filter(([, init]) => init.method === "DELETE")
      .map(([url]) => url);
  return { client, worker, fetch, deleted };
}

async function openBuffer() {
  const client = getMupdfClient();
  const worker = TestWorker.latest();
  worker.init();
  const opening = client.openDocument(new ArrayBuffer(8));
  await waitForMessages(worker, 1);
  worker.resolveMessage(0, 1);
  worker.messages.length = 0;
  return { client, worker, id: await opening };
}

async function openSnapshot() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mupdf-leases-"));
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  const files = path.join(directory, "snapshots");
  const snapshots = new PdfSnapshots(files);
  const pdf = await snapshots.create("main", (file) =>
    fs.writeFile(file, "%PDF-content"),
  );
  const respond = (url: string, init?: RequestInit) =>
    snapshots.respond(new Request(url, init));
  const fetch = vi.fn(respond);
  vi.stubGlobal("fetch", fetch);
  const client = getMupdfClient();
  const worker = TestWorker.latest();
  worker.init();
  const opening = client.openDocument(pdf);
  await waitForMessages(worker, 1);
  const [, , [source]] = worker.messages[0] as [
    string,
    number,
    [{ leaseUrl: string }],
  ];
  worker.resolveMessage(0, 1);
  const id = await opening;
  return {
    client,
    worker,
    fetch,
    files,
    snapshots,
    pdf,
    id,
    leaseUrl: source.leaseUrl,
    respond,
  };
}

describe("mupdf client worker lifecycle", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", TestWorker);
    resetMupdfClient();
    TestWorker.instances = [];
  });

  afterEach(() => {
    resetMupdfClient();
    vi.unstubAllGlobals();
  });

  it("revokes a crashed worker's lease while a second reader still holds the snapshot", async () => {
    const { worker, fetch, files, snapshots, pdf, leaseUrl, respond } =
      await openSnapshot();
    const healthy =
      pdfPrefix +
      (await (await respond(`${pdf.url}/lease`, { method: "POST" })).text());
    await snapshots.release("main", pdf.id);
    worker.fail("crash");
    expect(worker.terminated).toBe(true);
    expect(fetch).toHaveBeenLastCalledWith(leaseUrl, {
      method: "DELETE",
    });
    expect((await respond(`${leaseUrl}?offset=0&length=5`)).status).toBe(404);
    expect(await (await respond(`${healthy}?offset=0&length=5`)).text()).toBe(
      "%PDF-",
    );
    await respond(healthy, { method: "DELETE" });
    expect(await fs.readdir(files)).toEqual([]);
  });

  it.each([
    ["closeDocument", "success"],
    ["resetDocuments", "success"],
    ["closeDocument", "transport error"],
    ["resetDocuments", "500"],
    ["closeDocument", "404"],
  ])("collects the snapshot after %s replies (first DELETE: %s)", async (method, outcome) => {
    const {
      client,
      worker,
      fetch,
      files,
      snapshots,
      pdf,
      id,
      leaseUrl,
      respond,
    } = await openSnapshot();
    await snapshots.release("main", pdf.id);
    fetch.mockClear();
    const closing =
      method === "closeDocument"
        ? client.closeDocument(id)
        : client.resetDocuments();
    await waitForMessages(worker, 2);
    expect(worker.messages[1]).toMatchObject([method, 2, expect.any(Array)]);
    expect(fetch).not.toHaveBeenCalled();
    expect(await fs.readdir(files)).toEqual([`${pdf.id}.pdf`]);

    if (outcome === "transport error")
      fetch.mockRejectedValueOnce(new Error("lost request"));
    if (outcome === "500")
      fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    if (outcome === "404") await respond(leaseUrl, { method: "DELETE" });
    worker.resolveMessage(1, null);
    await closing;
    const attempts = outcome === "transport error" || outcome === "500" ? 2 : 1;
    expect(fetch.mock.calls).toEqual(
      Array(attempts).fill([leaseUrl, { method: "DELETE" }]),
    );
    expect(await fs.readdir(files)).toEqual([]);
    expect(worker.terminated).toBe(false);
  });

  it("opens a PDF buffer from another window without requesting a lease", async () => {
    const { client, worker, fetch } = setupLeases();
    const buffer = runInNewContext("new ArrayBuffer(16)");
    expect(buffer).not.toBeInstanceOf(ArrayBuffer);
    const opening = client.openDocument(buffer);
    await waitForMessages(worker, 1);
    expect(fetch).not.toHaveBeenCalled();
    expect(worker.messages[0]).toEqual([
      "openDocument",
      1,
      [buffer, "application/pdf"],
    ]);
    worker.resolveMessage(0, 1);
    expect(await opening).toBeGreaterThan(0);
  });

  it("validates file sources before acquiring leases", async () => {
    const { client, fetch } = setupLeases();
    for (const change of [
      { byteLength: 4 },
      { byteLength: 5.5 },
      { url: "https://example.org/" },
      { url: `${file.url}/lease` },
    ]) {
      await expect(client.openDocument({ ...file, ...change })).rejects.toThrow(
        "Invalid PDF",
      );
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    "reset",
    "shutdown",
    "shutdown after crash",
  ])("waits for a delayed lease and its DELETE on %s", async (action) => {
    const { client, worker, fetch, deleted } = setupLeases();
    let post!: (response: Response) => void;
    let revoke!: (response: Response) => void;
    fetch
      .mockReturnValueOnce(
        new Promise((resolve) => {
          post = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          revoke = resolve;
        }),
      );
    const opening = client.openDocument(file).catch((error) => error.name);
    const done = vi.fn();
    const crashed = action === "shutdown after crash";
    if (crashed) worker.fail("crash");
    const closing = (
      action === "reset" ? client.resetDocuments() : closeMupdfClient()
    ).then(done);
    if (!crashed) {
      await waitForMessages(worker, 1);
      worker.resolveMessage(0, null);
    }
    if (action === "shutdown")
      await expect(client.openDocument(file)).rejects.toThrow("shutting down");
    expect(done).not.toHaveBeenCalled();
    post(new Response("abc"));
    await vi.waitFor(() => expect(deleted()).toEqual([`${pdfPrefix}abc`]));
    expect(done).not.toHaveBeenCalled();
    const fresh = crashed ? getMupdfClient().openDocument(file) : null;
    revoke(new Response(null));
    expect(await opening).toBe(crashed ? "Error" : "AbortError");
    await closing;
    expect(worker.terminated).toBe(action !== "reset");
    if (fresh) {
      const replacement = TestWorker.latest();
      replacement.init();
      await waitForMessages(replacement, 1);
      replacement.resolveMessage(0, 1);
      await fresh;
    }
  });

  it.each([
    "crash",
    "destroy",
    "reset",
  ])("revokes a delayed lease after %s without opening it", async (action) => {
    const { client, worker, fetch, deleted } = setupLeases();
    let finish!: (response: Response) => void;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const opening = client.openDocument(file);
    let reset;
    if (action === "crash") worker.fail("crash");
    else if (action === "destroy") client.destroy();
    else reset = client.resetDocuments();
    finish(new Response("abc"));
    await expect(opening).rejects.toHaveProperty(
      "name",
      reset ? "AbortError" : "Error",
    );
    expect(deleted()).toEqual([`${pdfPrefix}abc`]);
    if (reset) {
      expect(worker.messages).toEqual([["resetDocuments", 1, []]]);
      worker.resolveMessage(0, null);
      await reset;
    } else expect(worker.messages).toHaveLength(0);
  });

  it.each([
    "worker",
    "postMessage",
  ])("revokes a lease on %s open failure", async (failure) => {
    const { client, worker, deleted } = setupLeases();
    if (failure === "postMessage")
      vi.spyOn(worker, "postMessage").mockImplementationOnce(() => {
        throw new Error("failed");
      });
    const opening = client.openDocument(file);
    if (failure === "worker") {
      await waitForMessages(worker, 1);
      worker.onmessage?.({
        data: ["ERROR", 1, { name: "Error", message: "failed" }],
      } as MessageEvent);
    }
    await expect(opening).rejects.toThrow("failed");
    client.destroy();
    expect(deleted()).toEqual([`${pdfPrefix}1`]);
  });

  it.each([
    true,
    false,
  ])("revokes a timed out open (worker initialized: %s)", async (initialized) => {
    vi.useFakeTimers();
    try {
      const { client, worker, deleted } = setupLeases(initialized);
      const opening = client.openDocument(file).catch((error) => error.message);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await opening).toContain("timeout");
      expect(worker.terminated).toBe(initialized);
      expect(deleted()).toEqual([`${pdfPrefix}1`]);
      if (!initialized) {
        worker.init();
        expect(worker.messages).toHaveLength(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a retired DELETE when a replacement worker also closes", async () => {
    const { client, worker, fetch, deleted } = setupLeases();
    const opening = client.openDocument(file);
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 1);
    let revoke!: (response: Response) => void;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        revoke = resolve;
      }),
    );
    const close = client.closeDocument(await opening);
    await waitForMessages(worker, 2);
    worker.resolveMessage(1, null);
    worker.fail("crash");
    getMupdfClient();
    const replacement = TestWorker.latest();
    replacement.init();
    const done = vi.fn();
    const shutdown = closeMupdfClient().then(done);
    await waitForMessages(replacement, 1);
    replacement.resolveMessage(0, null);
    await vi.waitFor(() => expect(replacement.terminated).toBe(true));
    expect(deleted()).toEqual([`${pdfPrefix}1`]);
    expect(done).not.toHaveBeenCalled();
    revoke(new Response(null));
    await Promise.all([shutdown, close]);
  });

  it.each([
    "success",
    "crash",
    "error",
  ])("tracks the lease until closeDocument replies (%s)", async (outcome) => {
    const { client, worker, deleted } = setupLeases();
    const opening = client.openDocument(file);
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 1);
    const close = client.closeDocument(await opening);
    await waitForMessages(worker, 2);
    expect(deleted()).toEqual([]);
    if (outcome === "success") {
      worker.resolveMessage(1, null);
      client.destroy();
      await close;
    } else {
      if (outcome === "crash") worker.fail("failed");
      else
        worker.onmessage?.({
          data: ["ERROR", 2, { name: "Error", message: "failed" }],
        } as MessageEvent);
      await expect(close).rejects.toThrow("failed");
      expect(worker.terminated).toBe(true);
    }
    expect(deleted()).toEqual([`${pdfPrefix}1`]);
  });

  it.each([
    "success",
    "crash",
  ])("revokes only unsent opens immediately during reset (%s)", async (outcome) => {
    const { client, worker, deleted } = setupLeases();
    const opened = client.openDocument(file);
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 1);
    await opened;
    const running = client.openDocument(file).catch((error) => error.name);
    const queued = client.openDocument(file).catch((error) => error.name);
    await waitForMessages(worker, 2);
    const reset = client.resetDocuments();
    expect(deleted()).toEqual([`${pdfPrefix}3`]);
    expect(await running).toBe("AbortError");
    expect(await queued).toBe("AbortError");
    worker.resolveMessage(1, 2);
    await waitForMessages(worker, 3);
    expect(worker.messages[2]).toEqual(["resetDocuments", 4, []]);
    if (outcome === "success") {
      worker.resolveMessage(2, null);
      client.destroy();
      await reset;
    } else {
      worker.fail("crash");
      await expect(reset).rejects.toThrow("crash");
    }
    expect(deleted().sort()).toEqual(
      ["1", "2", "3"].map((id) => pdfPrefix + id),
    );
  });

  it("terminates before revoking a queued close behind an aborted draw", async () => {
    vi.useFakeTimers();
    try {
      const { client, worker, fetch, deleted } = setupLeases();
      const opening = client.openDocument(file);
      await waitForMessages(worker, 1);
      worker.resolveMessage(0, 1);
      const id = await opening;
      fetch.mockClear();
      const terminate = vi.spyOn(worker, "terminate");
      const first = client.countPages(id);
      await vi.advanceTimersByTimeAsync(500);
      const controller = new AbortController();
      const draw = client
        .drawPage(id, 0, 72, controller.signal)
        .catch((error) => error.name);
      await vi.advanceTimersByTimeAsync(500);
      const close = client.closeDocument(id).catch((error) => error.message);
      await vi.advanceTimersByTimeAsync(14_000);
      worker.resolveMessage(1, 3);
      await first;
      await waitForMessages(worker, 3);
      await vi.advanceTimersByTimeAsync(1_000);
      controller.abort();
      expect(await draw).toBe("AbortError");
      // The queued close expires at 31s, before the draw watchdog at 45s.
      await vi.advanceTimersByTimeAsync(14_999);
      expect(worker.terminated).toBe(false);
      expect(deleted()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await close).toContain("timeout: closeDocument");
      expect(worker.messages).toHaveLength(3);
      expect(terminate).toHaveBeenCalledBefore(fetch);
      expect(deleted()).toEqual([`${pdfPrefix}1`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    "closeDocument",
    "resetDocuments",
  ])("terminates before revoking when posting %s throws", async (method) => {
    const { client, worker, fetch, deleted } = setupLeases();
    const opening = client.openDocument(file);
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 1);
    const id = await opening;
    fetch.mockClear();
    const terminate = vi.spyOn(worker, "terminate");
    vi.spyOn(worker, "postMessage").mockImplementationOnce(() => {
      if (method === "resetDocuments")
        throw new DOMException("post failed", "AbortError");
      throw new Error("post failed");
    });
    const closing =
      method === "closeDocument"
        ? client.closeDocument(id)
        : client.resetDocuments();
    await expect(closing).rejects.toThrow("post failed");
    expect(terminate).toHaveBeenCalledBefore(fetch);
    expect(deleted()).toEqual([`${pdfPrefix}1`]);
  });

  it("hands a cancelled close to the next reset without revoking early", async () => {
    const { client, worker, deleted } = setupLeases();
    const opening = client.openDocument(file);
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 1);
    const close = client.closeDocument(await opening);
    await waitForMessages(worker, 2);
    const reset = client.resetDocuments();
    await expect(close).rejects.toHaveProperty("name", "AbortError");
    worker.resolveMessage(1, null);
    await waitForMessages(worker, 3);
    expect(deleted()).toEqual([]);
    expect(worker.terminated).toBe(false);
    worker.resolveMessage(2, null);
    await reset;
    expect(deleted()).toEqual([`${pdfPrefix}1`]);
  });

  it("keeps all five viewer documents open across private snapshot opens and closes", async () => {
    const { client, worker, deleted } = setupLeases();
    const viewers = Array.from({ length: 5 }, (_, index) => ({
      ...file,
      id: String(index),
      url: pdfPrefix + index,
    }));
    let message = 0;
    async function reply(method: string, value: unknown) {
      await waitForMessages(worker, message + 1);
      expect((worker.messages[message] as unknown[])[0]).toBe(method);
      worker.resolveMessage(message++, value);
    }
    const ids = [];
    for (const [index, source] of viewers.entries()) {
      const opening = getOrOpenDocument(source);
      await reply("openDocument", index + 1);
      await reply("getAllPageSizes", [{ width: 100, height: 200 }]);
      ids.push((await opening).docId);
    }
    for (const id of [6, 7, 8]) {
      const opening = client.openDocument({
        ...file,
        id: String(id),
        url: pdfPrefix + id,
      });
      await reply("openDocument", id);
      const close = client.closeDocument(await opening);
      await reply("closeDocument", null);
      await close;
    }
    expect(deleted()).toEqual([6, 7, 8].map((id) => pdfPrefix + id));
    for (const [index, source] of viewers.entries()) {
      expect(getCachedDocument(source)?.docId).toBe(ids[index]);
    }
    const render = client.renderThumbnail(ids[0], 0, 100);
    await reply("renderThumbnail", new ArrayBuffer(12));
    expect((await render).byteLength).toBe(12);
  });

  it("rejects callers when the worker fails before INIT", async () => {
    const client = getMupdfClient();
    const opening = client.openDocument(new ArrayBuffer(8));

    const worker = TestWorker.latest();
    worker.fail("init exploded");

    await expect(opening).rejects.toThrow("MuPDF worker failed: init exploded");
    expect(worker.terminated).toBe(true);
    expect(getMupdfClient()).not.toBe(client);
  });

  it("releases the old worker on project close without invalidating a new project", async () => {
    const first = getOrOpenDocument(new Uint8Array([1, 4, 9]));
    const oldWorker = await waitForWorker();
    oldWorker.init();
    await waitForMessages(oldWorker, 1);
    oldWorker.resolveMessage(0, 8);
    await waitForMessages(oldWorker, 2);
    oldWorker.resolveMessage(1, [{ width: 100, height: 200 }]);
    await first;
    const close = clearDocCache();
    await waitForMessages(oldWorker, 3);
    expect((oldWorker.messages[2] as unknown[])[0]).toBe("resetDocuments");
    expect(oldWorker.terminated).toBe(false);
    const freshData = new Uint8Array([2, 4, 6]);
    const fresh = getOrOpenDocument(freshData);
    const worker = await waitForWorker();
    expect(worker).not.toBe(oldWorker);
    worker.init();
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 1);
    await waitForMessages(worker, 2);
    worker.resolveMessage(1, [{ width: 100, height: 200 }]);
    const { docId } = await fresh;
    const revision = getMupdfClientRevision();
    oldWorker.resolveMessage(2, null);
    await close;
    expect(oldWorker.terminated).toBe(true);
    expect(worker.terminated).toBe(false);
    expect(getMupdfClientRevision()).toBe(revision);
    expect(getCachedDocument(freshData)?.docId).toBe(docId);
  });

  it("does not start a worker just to close an unused project", async () => {
    await clearDocCache();
    expect(TestWorker.instances).toHaveLength(0);
  });

  it("rejects pending calls after runtime failure and recreates a fresh worker", async () => {
    const { client, worker, id } = await openBuffer();
    const pendingCall = client.countPages(id);
    await waitForMessages(worker, 1);
    worker.fail("runtime exploded");
    await expect(pendingCall).rejects.toThrow(
      "MuPDF worker failed: runtime exploded",
    );
    expect(worker.terminated).toBe(true);
    const fresh = await openBuffer();
    expect(fresh.client).not.toBe(client);
    expect(fresh.id).not.toBe(id);
    await expect(fresh.client.drawPage(id, 0, 72)).rejects.toThrow(
      "Unknown MuPDF document",
    );
    await expect(fresh.client.closeDocument(id)).rejects.toThrow(
      "Unknown MuPDF document",
    );
    const countPages = fresh.client.countPages(fresh.id);
    await waitForMessages(fresh.worker, 1);
    expect(fresh.worker.messages[0]).toEqual(["countPages", 2, [1]]);
    fresh.worker.resolveMessage(0, 12);
    await expect(countPages).resolves.toBe(12);
  });

  it("discards obsolete queued rendering while keeping the worker alive", async () => {
    const { client, worker, id } = await openBuffer();
    const revision = getMupdfClientRevision();
    const first = client.drawPage(id, 0, 72).catch((error) => error.name);
    const second = client.drawPage(id, 1, 72).catch((error) => error.name);
    await waitForMessages(worker, 1);
    expect(worker.messages).toHaveLength(1);
    const reset = client.resetDocuments();
    const opened = client.openDocument(new ArrayBuffer(4));
    expect(await first).toBe("AbortError");
    expect(await second).toBe("AbortError");
    worker.resolveMessage(0, null);
    await waitForMessages(worker, 2);
    expect((worker.messages[1] as unknown[])[0]).toBe("resetDocuments");
    worker.resolveMessage(1, null);
    await reset;
    await waitForMessages(worker, 3);
    expect((worker.messages[2] as unknown[])[0]).toBe("openDocument");
    worker.resolveMessage(2, 2);
    expect(await opened).not.toBe(id);
    expect(getMupdfClientRevision()).not.toBe(revision);
    await expect(client.countPages(id)).rejects.toThrow(
      "Unknown MuPDF document",
    );
    expect(worker.terminated).toBe(false);
    expect(getMupdfClient()).toBe(client);
  });

  it("still terminates a stuck active job after its callers are cancelled", async () => {
    vi.useFakeTimers();
    try {
      const { client, worker, id } = await openBuffer();
      const drawing = client.drawPage(id, 0, 72).catch((error) => error.name);
      await waitForMessages(worker, 1);
      const reset = client.resetDocuments().catch((error) => error.message);
      expect(await drawing).toBe("AbortError");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await reset).toContain("timed out");
      expect(worker.terminated).toBe(true);
      expect(getMupdfClient()).not.toBe(client);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let an old document open repopulate the cache after a refresh", async () => {
    const data = new Uint8Array([6, 5, 4]);
    const old = getOrOpenDocument(data).catch((error) => error.name);
    const worker = await waitForWorker();
    worker.init();
    await waitForMessages(worker, 1);
    prepareForNewPdfRevision();
    const fresh = getOrOpenDocument(data);
    expect(await old).toBe("AbortError");
    worker.resolveMessage(0, 40);
    await waitForMessages(worker, 2);
    worker.resolveMessage(1, null);
    await waitForMessages(worker, 3);
    worker.resolveMessage(2, 41);
    await waitForMessages(worker, 4);
    worker.resolveMessage(3, [{ width: 100, height: 200 }]);
    const { docId } = await fresh;
    expect(getCachedDocument(data)?.docId).toBe(docId);
  });

  it("shares concurrent document opens", async () => {
    const data = new Uint8Array([8, 7, 6, 5]);
    const first = getOrOpenDocument(data);
    const second = getOrOpenDocument(data);
    const worker = await waitForWorker();
    worker.init();
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 21);
    await waitForMessages(worker, 2);
    worker.resolveMessage(1, [{ width: 100, height: 100 }]);
    expect(await first).toEqual(await second);
    expect(worker.messages).toHaveLength(2);
  });

  it("drops cancelled detail jobs without sending them to the worker", async () => {
    const { client, worker, id } = await openBuffer();
    const base = client.drawPage(id, 0, 72);
    const controller = new AbortController();
    const region = { x: 100, y: 100, width: 100, height: 100, scale: 24 };
    const detail = client
      .drawPageRegion(id, 0, region, controller.signal)
      .catch((error) => error.name);
    await waitForMessages(worker, 1);
    controller.abort();
    expect(await detail).toBe("AbortError");
    const next = client.countPages(id);
    worker.resolveMessage(0, null);
    await base;
    await waitForMessages(worker, 2);
    expect((worker.messages[1] as unknown[])[0]).toBe("countPages");
    worker.resolveMessage(1, 1);
    expect(await next).toBe(1);
  });

  it("waits for an executing cancelled detail job before starting the next worker job", async () => {
    const { client, worker, id } = await openBuffer();
    const controller = new AbortController();
    const detail = client
      .drawPageRegion(
        id,
        0,
        { x: 0, y: 0, width: 10, height: 10, scale: 24 },
        controller.signal,
      )
      .catch((error) => error.name);
    await waitForMessages(worker, 1);
    controller.abort();
    expect(await detail).toBe("AbortError");
    const next = client.countPages(id);
    await Promise.resolve();
    expect(worker.messages).toHaveLength(1);
    worker.resolveMessage(0, null);
    await waitForMessages(worker, 2);
    worker.resolveMessage(1, 1);
    expect(await next).toBe(1);
    expect(worker.terminated).toBe(false);
  });

  it("releases pixels from a render cancelled while executing", async () => {
    class TestImageBitmap {
      close = vi.fn();
    }
    vi.stubGlobal("ImageBitmap", TestImageBitmap);
    const { client, worker, id } = await openBuffer();
    const controller = new AbortController();
    const render = client
      .drawPage(id, 0, 72, controller.signal)
      .catch((error) => error.name);
    await waitForMessages(worker, 1);
    controller.abort();
    expect(await render).toBe("AbortError");
    const pixels = new TestImageBitmap();
    worker.resolveMessage(0, pixels);
    expect(pixels.close).toHaveBeenCalledOnce();
  });

  it("drops cached document IDs after worker reset", async () => {
    const pdfData = new Uint8Array([1, 2, 3, 4]);
    const opened = getOrOpenDocument(pdfData);

    const worker = await waitForWorker();
    worker.init();
    await waitForMessages(worker, 1);
    worker.resolveMessage(0, 7);
    await waitForMessages(worker, 2);
    worker.resolveMessage(1, [{ width: 100, height: 200 }]);

    await expect(opened).resolves.toEqual({
      docId: expect.any(Number),
      pageSizes: [{ width: 100, height: 200 }],
      cacheHit: false,
    });
    expect(getCachedDocument(pdfData)?.docId).toBe((await opened).docId);

    resetMupdfClient();

    expect(getCachedDocument(pdfData)).toBeNull();
  });

  it("removes obsolete whole-page zooms and sends only the latest queued render", async () => {
    const { client, worker, id } = await openBuffer();
    const running = new AbortController();
    const first = client
      .drawPage(id, 0, 72, running.signal)
      .catch((error) => error.name);
    await waitForMessages(worker, 1);
    running.abort();
    expect(await first).toBe("AbortError");
    for (let dpi = 80; dpi < 100; dpi++) {
      const controller = new AbortController();
      const obsolete = client
        .drawPage(id, 0, dpi, controller.signal)
        .catch((error) => error.name);
      await Promise.resolve();
      controller.abort();
      expect(await obsolete).toBe("AbortError");
    }
    const latest = client.drawPage(id, 0, 100);
    await Promise.resolve();
    expect(worker.messages).toHaveLength(1);
    worker.resolveMessage(0, null);
    await waitForMessages(worker, 2);
    expect((worker.messages[1] as unknown[])[2]).toEqual([1, 0, 100]);
    worker.resolveMessage(1, "latest pixels");
    expect(await latest).toBe("latest pixels");
    expect(worker.terminated).toBe(false);
  });

  it("does not enqueue whole-page renders aborted before dispatch", async () => {
    const { client, worker, id } = await openBuffer();
    const controller = new AbortController();
    const render = client
      .drawPage(id, 0, 72, controller.signal)
      .catch((error) => error.name);
    controller.abort();
    expect(await render).toBe("AbortError");
    await expect(
      client.drawPage(id, 0, 72, controller.signal),
    ).rejects.toHaveProperty("name", "AbortError");
    await Promise.resolve();
    expect(worker.messages).toHaveLength(0);
  });
});
