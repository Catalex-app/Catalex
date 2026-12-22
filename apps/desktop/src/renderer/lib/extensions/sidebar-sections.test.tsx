import { expect, it } from "vitest";
import {
  customExtensionSectionId,
  isExtensionSettingsSection,
  parseCustomExtensionSectionId,
} from "../../../builtin-extensions";
import {
  orderSidebarExtensions,
  customSidebarContent,
  customSidebarSections,
  mergeSidebarOrder,
} from "./sidebar-sections";
import type { InstalledExtensionSummary } from "./custom-types";

it("puts saved IDs first, ignoring absent entries and preserving registration order", () => {
  const sections = [
    { key: "zotero" },
    { key: "ext:files" },
    { key: "ext:papers" },
    { key: "ext:todo" },
  ];
  expect(orderSidebarExtensions(sections, ["todo", "absent", "files"])).toEqual(
    [sections[3], sections[1], sections[0], sections[2]],
  );
  expect(orderSidebarExtensions(sections, [])).toEqual(sections);
  expect(sections[0].key).toBe("zotero");
});
it("isolates roles and never lets custom IDs shadow core panel keys", () => {
  const entry: InstalledExtensionSummary = {
    id: "outline",
    trusted: true,
    status: "installed",
    enabled: true,
    manifest: {
      id: "outline",
      schemaVersion: 1,
      name: "Review notes",
      description: "Notes",
      version: "1",
      roles: ["reviewer"],
      settings: [],
      sidebar: { defaultHeight: 130, items: [] },
    },
    sourcePathHint: "",
    trustedDigest: "a",
    installRevision: "first",
    configRevision: 0,
    installedDigest: "a",
    trustedMcpSignature: null,
    installedAt: "",
    mcpEnabled: false,
    enabledTools: [],
    discoveredTools: [],
    error: null,
  };
  const another = { ...entry, id: "second" };
  const shared: InstalledExtensionSummary = {
    ...entry,
    id: "shared",
    manifest: { ...entry.manifest!, roles: ["welcome", "author", "reviewer"] },
  };
  const welcome: InstalledExtensionSummary = {
    ...entry,
    id: "home",
    manifest: { ...entry.manifest!, roles: ["welcome"] },
  };
  const aa = { ...shared, id: "aa", enabled: false };
  const bb = { ...shared, id: "bb" };
  const saved = mergeSidebarOrder([aa, bb], "author", [], ["bb", "zotero"]);
  expect(saved).toEqual(["bb", "aa", "zotero"]);
  aa.enabled = true;
  expect(
    orderSidebarExtensions(
      [{ key: "zotero" }, ...customSidebarSections([aa, bb], "author")],
      saved,
    ).map((s) => s.key),
  ).toEqual(["ext:bb", "ext:aa", "zotero"]);
  const installed = [entry, welcome, shared];
  const author = customSidebarSections(installed, "author");
  const reviewer = customSidebarSections(installed, "reviewer");
  expect(
    orderSidebarExtensions(
      [{ key: "zotero" }, ...author],
      ["home", "shared", "zotero"],
    ).map((s) => s.key),
  ).toEqual(["ext:shared", "zotero"]);
  expect(
    orderSidebarExtensions(reviewer, ["shared", "home", "outline"]).map(
      (s) => s.key,
    ),
  ).toEqual(["ext:shared", "ext:outline"]);
  const single = customSidebarContent([entry], "reviewer");
  const both = customSidebarContent([another, entry], "reviewer");
  expect(single[0].Content).toBe(both[1].Content);
  expect(single[0].key).toBe(both[1].key);
  expect(customSidebarSections([entry], "author")).toEqual([]);
  expect(customSidebarSections([entry], "reviewer")).toMatchObject([
    { key: "ext:outline", title: "Review notes", defaultBodyHeight: 130 },
  ]);
  expect(
    customSidebarSections(
      [
        { ...entry, enabled: false },
        { ...entry, trusted: false },
        { ...entry, manifest: null, status: "error" },
      ],
      "reviewer",
    ),
  ).toEqual([]);
});
it("accepts only built-ins, Manage and valid non-reserved IDs", () => {
  for (const id of [
    "zotero",
    "spelling",
    "extensions-manage",
    "ext:a1",
    "ext:two-words",
    customExtensionSectionId("a".repeat(48)),
  ])
    expect(isExtensionSettingsSection(id)).toBe(true);
  for (const id of [
    "",
    "a",
    "A1",
    "0a",
    "../bad",
    "bad/path",
    "aa:bb",
    "a--b",
    "ab-",
    "a".repeat(49),
    "zotero",
    "spelling",
    "core",
    "manage",
    "extensions",
    "catalex",
    "author",
    "reviewer",
  ])
    expect(
      parseCustomExtensionSectionId(customExtensionSectionId(id)),
    ).toBeNull();
});
