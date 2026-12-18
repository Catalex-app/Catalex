import { invoke } from "@/lib/desktop/core";
import { readFile, writeFile } from "@/lib/desktop/fs";

import type { PdfFileSource } from "../../../shared/ipc-contracts";
export type { PdfFileSource } from "../../../shared/ipc-contracts";
export type PdfSource = Uint8Array | PdfFileSource;

// Sources can be shared by live/history viewers, the document cache and undo
// state. Collect only after all JS owners are gone. Native leases additionally
// protect active worker streams; window close/startup removes abandoned files.
const collected = new FinalizationRegistry<string>((id) => {
  void invoke("desktop:pdf:release", { id }).catch(() => {});
});
export function trackPdfSource(source: PdfFileSource): PdfFileSource {
  collected.register(source, source.id, source);
  return source;
}
/** Deterministic cleanup for isolated, single-owner previews and stale results. */
export function releasePdfSource(source: PdfSource | null): void {
  if (!source || ArrayBuffer.isView(source)) return;
  collected.unregister(source);
  void invoke("desktop:pdf:release", { id: source.id }).catch(() => {});
}

export async function openPdfSource(path: string): Promise<PdfSource> {
  if (!window.catalex) return readFile(path);
  return trackPdfSource(
    await invoke<PdfFileSource>("desktop:pdf:open", { path }),
  );
}
export async function exportPdfSource(source: PdfSource, path: string) {
  if (ArrayBuffer.isView(source)) return writeFile(path, source);
  return invoke("desktop:pdf:export", { id: source.id, path });
}
export function pdfOpenArgument(
  source: PdfSource,
): ArrayBuffer | PdfFileSource {
  return ArrayBuffer.isView(source)
    ? (source.slice().buffer as ArrayBuffer)
    : source;
}
