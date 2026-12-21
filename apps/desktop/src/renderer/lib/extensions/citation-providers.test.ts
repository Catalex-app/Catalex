// @vitest-environment jsdom
import "@/__tests__/mocks/desktop";
import { afterEach, expect, it, vi } from "vitest";
import { buildProjectCitationIndex } from "../citation-index";
import { useZoteroStore } from "@/stores/zotero-store";
import type { ZoteroItemSummary, ZoteroSearchResult } from "../zotero-api";
import { CITATION_SOURCE_PROVIDERS } from "./citation-providers";

const store = useZoteroStore.getState();
const [provider] = CITATION_SOURCE_PROVIDERS;
const results: ZoteroSearchResult = {
  items: [
    {
      libraryId: "group:1",
      key: "ABC",
      citekey: "author",
      title: "Paper",
      authors: ["Author"],
      year: "2026",
      venue: null,
    } as ZoteroItemSummary,
  ],
  totalResults: 1,
  effectiveScope: "project",
};
afterEach(() => {
  useZoteroStore.setState(store, true);
});
it("honors cancellation before and after the native query", async () => {
  let resolve!: (value: ZoteroSearchResult) => void;
  const searchItems = vi.fn(
    () =>
      new Promise<ZoteroSearchResult>((finish) => {
        resolve = finish;
      }),
  );
  useZoteroStore.setState({ searchItems });
  const controller = new AbortController();
  const pending = provider.search("author", controller);
  controller.abort();
  resolve(results);
  expect(await pending).toEqual([]);
  expect(await provider.search("again", controller)).toEqual([]);
  expect(searchItems).toHaveBeenCalledOnce();
});
it("uses stable library identity, excluding mapped and already cited keys", async () => {
  useZoteroStore.setState({
    searchItems: async () => results,
    projectConfig: {
      enabled: true,
      scope: { mode: "all", libraries: [], tags: [], collections: [] },
      itemKeyMap: { "group:1:ABC": "other" },
      targetBibPath: null,
      lastSyncedAt: null,
    },
  });
  const [candidate] = await provider.search("", new AbortController());
  expect(candidate).toMatchObject({
    id: "group:1:ABC",
    providerId: provider.id,
    key: "author",
    title: "Paper",
    year: "2026",
    metadata: { libraryId: "group:1", key: "ABC" },
  });
  const index = buildProjectCitationIndex([]);
  expect(
    provider.isDuplicateInIndex(candidate, index, new Set(["other"])),
  ).toBe(true);
  expect(
    provider.isDuplicateInIndex(candidate, index, new Set(["author"])),
  ).toBe(true);
  expect(provider.isDuplicateInIndex(candidate, index, new Set())).toBe(false);
});
