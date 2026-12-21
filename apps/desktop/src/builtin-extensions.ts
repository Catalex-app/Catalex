export type BuiltinExtensionId = "zotero" | "spelling";
export type BuiltinExtensionRole = "author" | "reviewer";

export interface BuiltinExtensionMeta {
  id: BuiltinExtensionId;
  name: string;
  description: string;
  roles: readonly BuiltinExtensionRole[];
  settingsSectionId: BuiltinExtensionId;
  externalUrlSchemes: readonly string[];
}

export const ZOTERO_META = {
  id: "zotero",
  name: "Zotero",
  description: "Search your Zotero library and insert citations.",
  roles: ["author"],
  settingsSectionId: "zotero",
  externalUrlSchemes: ["zotero:"],
} as const satisfies BuiltinExtensionMeta;

export const SPELLING_META = {
  id: "spelling",
  name: "Spell Check",
  description: "Underline misspelled prose and offer dictionary suggestions.",
  roles: ["author", "reviewer"],
  settingsSectionId: "spelling",
  externalUrlSchemes: [],
} as const satisfies BuiltinExtensionMeta;

export const BUILTIN_EXTENSION_META: readonly BuiltinExtensionMeta[] = [
  ZOTERO_META,
  SPELLING_META,
];
export const BUILTIN_EXTENSION_SECTION_IDS = BUILTIN_EXTENSION_META.map(
  (extension) => extension.settingsSectionId,
);
export const BUILTIN_EXTENSION_EXTERNAL_SCHEMES =
  BUILTIN_EXTENSION_META.flatMap((extension) => extension.externalUrlSchemes);

export function isBuiltinExtensionSectionId(
  value: unknown,
): value is BuiltinExtensionMeta["settingsSectionId"] {
  return BUILTIN_EXTENSION_SECTION_IDS.some((id) => id === value);
}
