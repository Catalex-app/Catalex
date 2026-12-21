import { expect, it, vi } from "vitest";
import { createZoteroContextBadge } from "../chat-context";
import { open } from "../desktop/shell";
import {
  getExtensionSnapshotMeta,
  isExtensionChatContext,
  resolveChatContextProvider,
} from "./chat-context-providers";

vi.mock("../desktop/shell", () => ({ open: vi.fn() }));
vi.mock("@/stores/zotero-store", () => {
  throw new Error("Snapshot reader must not load the connector");
});

const saved = createZoteroContextBadge({
  libraryId: "group:7",
  itemKey: "KEY",
  title: "Proof",
  year: "2026",
  citekey: "test",
  bibtex: "@book{test}",
});
it("reads and opens saved references without a running extension", () => {
  const provider = resolveChatContextProvider(saved)!;
  expect(isExtensionChatContext(saved)).toBe(true);
  expect(provider.isAvailable()).toBe(false);
  expect(provider.tooltip(saved)).toBe("Proof (2026)");
  expect(provider.ariaLabel(saved)).toBe("Open Zotero reference Proof");
  expect(provider.dataAttribute).toBe("data-zotero-chip");
  expect(provider.formatPrompt(saved)).toContain("@book{test}");
  provider.activate(saved);
  expect(open).toHaveBeenCalledWith("zotero://select/groups/7/items/KEY");
  provider.activate({
    ...saved,
    zotero: { ...saved.zotero!, itemKey: "bad/key" },
  });
  expect(open).toHaveBeenCalledOnce();
});
it("recognizes extension history independently of availability", () => {
  expect(getExtensionSnapshotMeta("[zotero] Before Zotero sync")?.label).toBe(
    "Before Zotero",
  );
  expect(
    getExtensionSnapshotMeta("[zotero] Created references.bib")?.label,
  ).toBe("Zotero");
  expect(getExtensionSnapshotMeta("[manual] [zotero]")).toBeUndefined();
});
