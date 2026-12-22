export type BuiltinExtensionId = "zotero" | "spelling";
export type BuiltinExtensionRole = "welcome" | "author" | "reviewer";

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

export const EXTENSIONS_MANAGE_SECTION_ID = "extensions-manage";
export type ExtensionSettingsSection =
  | BuiltinExtensionId
  | typeof EXTENSIONS_MANAGE_SECTION_ID
  | `ext:${string}`;

export function customExtensionSectionId(id: string) {
  return `ext:${id}` as const;
}

// Keep in sync with extension_manifest::validate_extension_id.
const reservedIds = new Set<string>([
  ...BUILTIN_EXTENSION_SECTION_IDS,
  "manage",
  "core",
  "catalex",
  "extensions",
  "author",
  "reviewer",
]);
export function parseCustomExtensionSectionId(section: unknown) {
  if (typeof section !== "string" || !section.startsWith("ext:")) return null;
  const id = section.slice(4);
  return /^[a-z][a-z0-9-]{1,47}$/.test(id) &&
    !id.endsWith("-") &&
    !id.includes("--") &&
    !reservedIds.has(id)
    ? id
    : null;
}

export function isExtensionSettingsSection(
  value: unknown,
): value is ExtensionSettingsSection {
  return (
    value === EXTENSIONS_MANAGE_SECTION_ID ||
    isBuiltinExtensionSectionId(value) ||
    parseCustomExtensionSectionId(value) !== null
  );
}
