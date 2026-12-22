import { LibraryIcon, SpellCheckIcon, type LucideIcon } from "lucide-react";
import { type ComponentType, useMemo } from "react";
import {
  customExtensionSectionId,
  EXTENSIONS_MANAGE_SECTION_ID,
  type ExtensionSettingsSection,
  type BuiltinExtensionId,
  type BuiltinExtensionMeta,
  type BuiltinExtensionRole,
  SPELLING_META,
  ZOTERO_META,
} from "../../../builtin-extensions";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { isActiveExtension } from "./custom-types";
import { SpellingSettings } from "@/components/settings/spelling-settings";
import { SPELLING_LANGUAGES } from "@/lib/spelling/types";
import { useSettingsStore } from "@/stores/settings-store";
import { ZoteroSettings } from "@/components/settings/zotero-settings";
import type { KeyboardShortcutActionId } from "@/lib/keyboard-shortcuts";
import { useZoteroStore } from "@/stores/zotero-store";

type GlobalStatus = { loaded: boolean; enabled: boolean };
export interface ExtensionSettingsSearchEntry {
  id: string;
  label: string;
  searchText: string[];
  valueLabel?: string;
  searchOptions?: { label: string; value: string }[];
  scrollRowId?: string;
}

export interface BuiltinExtensionDefinition extends BuiltinExtensionMeta {
  icon: LucideIcon;
  settings: {
    sectionId: BuiltinExtensionMeta["settingsSectionId"];
    enableRowId: string;
    Component: ComponentType;
    getSearchEntries(enabled: boolean): ExtensionSettingsSearchEntry[];
  };
  shortcutIds?: readonly KeyboardShortcutActionId[];
  getGlobalStatus(): GlobalStatus;
  useGlobalStatus(): GlobalStatus;
  ensureGlobalStatusLoaded?(refresh?: boolean): Promise<void>;
}

const enableRowId = "manage-ext-zotero";
const zoteroSearchEntries = [
  {
    id: enableRowId,
    label: "Zotero extension",
    searchText: [
      "Zotero extension",
      "Enable Zotero",
      "zotero",
      "extension",
      "enable",
      "disable",
      "sidebar",
    ],
  },
  {
    id: "zotero-status",
    label: "Status",
    searchText: [
      "Zotero",
      "Overview",
      "Connection",
      "Status",
      "Refresh",
      "Bibliography",
      "Citations",
    ],
  },
  {
    id: "zotero-local-api",
    label: "Local API",
    searchText: [
      "Zotero",
      "Local",
      "Local API",
      "Zotero Local API",
      "Zotero Desktop",
      "127.0.0.1",
      "Connector",
    ],
  },
  {
    id: "zotero-local-port",
    label: "Local port",
    searchText: [
      "Zotero",
      "Local port",
      "Port",
      "23119",
      "127.0.0.1",
      "Better BibTeX",
    ],
  },
  {
    id: "zotero-bbt",
    label: "Better BibTeX",
    searchText: [
      "Zotero",
      "Better BibTeX",
      "BBT",
      "Citekeys",
      "JSON-RPC",
      "Plugin",
    ],
  },
  {
    id: "zotero-web-api",
    label: "Web API",
    searchText: [
      "Zotero",
      "Web API",
      "Zotero Web API",
      "Cloud",
      "Fallback",
      "api.zotero.org",
    ],
  },
  {
    id: "zotero-web-api-key",
    label: "API key",
    searchText: [
      "Zotero",
      "API key",
      "Web API key",
      "Cloud",
      "Fallback",
      "Connection",
    ],
  },
  {
    id: "zotero-mcp",
    label: "Agent Tools (MCP)",
    searchText: [
      "Zotero",
      "Agent Tools",
      "MCP",
      "Expose tools to agents",
      "zotero_browse",
      "zotero_search",
      "zotero_get_item",
    ],
  },
];

function globalStatus(enabled: boolean | undefined): GlobalStatus {
  return { loaded: enabled !== undefined, enabled: enabled === true };
}

export const ZOTERO_EXTENSION: BuiltinExtensionDefinition = {
  ...ZOTERO_META,
  icon: LibraryIcon,
  settings: {
    sectionId: ZOTERO_META.settingsSectionId,
    enableRowId,
    Component: ZoteroSettings,
    getSearchEntries(enabled) {
      return zoteroSearchEntries.map((entry) => ({
        ...entry,
        scrollRowId: !enabled
          ? enableRowId
          : entry.id === enableRowId
            ? "zotero-status"
            : entry.id,
      }));
    },
  },
  shortcutIds: ["zotero-quick-cite"],
  getGlobalStatus: () =>
    globalStatus(useZoteroStore.getState().status?.extensionEnabled),
  useGlobalStatus() {
    return globalStatus(
      useZoteroStore((state) => state.status?.extensionEnabled),
    );
  },
  async ensureGlobalStatusLoaded(refresh = false) {
    const state = useZoteroStore.getState();
    if ((refresh || state.status === null) && !state.isLoadingStatus) {
      await state.refreshStatus();
    }
  },
};

export const SPELLING_EXTENSION: BuiltinExtensionDefinition = {
  ...SPELLING_META,
  icon: SpellCheckIcon,
  settings: {
    sectionId: SPELLING_META.settingsSectionId,
    enableRowId: "manage-ext-spelling",
    Component: SpellingSettings,
    getSearchEntries(enabled) {
      const { spellingLanguage } = useSettingsStore.getState();
      return [
        {
          id: "manage-ext-spelling",
          label: "Spell Check",
          valueLabel: enabled ? "On" : "Off",
          searchText: ["Spell Check", "Spelling", "Dictionary", "Extension"],
        },
        {
          id: "spelling-language",
          label: "Spelling Language",
          valueLabel: SPELLING_LANGUAGES.find(
            ({ value }) => value === spellingLanguage,
          )?.label,
          searchText: [
            "Spelling Language",
            "Dictionary",
            ...SPELLING_LANGUAGES.flatMap(({ label, value }) => [label, value]),
          ],
          searchOptions: SPELLING_LANGUAGES,
        },
        {
          id: "personal-dictionary",
          label: "Personal Dictionary",
          searchText: ["Personal Dictionary", "Spelling", "Added words"],
        },
      ].map((entry) => ({
        ...entry,
        scrollRowId: !enabled
          ? "manage-ext-spelling"
          : entry.id === "manage-ext-spelling"
            ? "spelling-language"
            : entry.id,
      }));
    },
  },
  getGlobalStatus: () => globalStatus(useSettingsStore.getState().spellCheck),
  useGlobalStatus() {
    return globalStatus(useSettingsStore((state) => state.spellCheck));
  },
};

const definitions: Record<BuiltinExtensionId, BuiltinExtensionDefinition> = {
  zotero: ZOTERO_EXTENSION,
  spelling: SPELLING_EXTENSION,
};
export const BUILTIN_EXTENSIONS = Object.values(definitions);

export function getBuiltinExtension(id: BuiltinExtensionId) {
  return definitions[id];
}

export function getBuiltinExtensionBySettingsSection(section: string | null) {
  return BUILTIN_EXTENSIONS.find(
    (extension) => extension.settings.sectionId === section,
  );
}

export function extensionSupportsRole(
  id: BuiltinExtensionId,
  role: BuiltinExtensionRole,
) {
  return getBuiltinExtension(id).roles.includes(role);
}

export function isExtensionGloballyEnabled(id: BuiltinExtensionId) {
  const { loaded, enabled } = getBuiltinExtension(id).getGlobalStatus();
  return loaded && enabled;
}

export async function ensureAllExtensionStatusesLoaded(refresh = false) {
  await Promise.all(
    BUILTIN_EXTENSIONS.map((extension) =>
      extension.ensureGlobalStatusLoaded?.(refresh),
    ),
  );
}

// Keep hook order static as built-ins are added.
export function useEnabledExtensions(): Record<BuiltinExtensionId, boolean> {
  const { enabled: zotero } = ZOTERO_EXTENSION.useGlobalStatus();
  const { enabled: spelling } = SPELLING_EXTENSION.useGlobalStatus();
  return useMemo(() => ({ zotero, spelling }), [zotero, spelling]);
}

export function useExtensionSearchEntries(
  enabled: Record<BuiltinExtensionId, boolean>,
) {
  // Rebuild the search labels when the selected dictionary changes.
  const spellingLanguage = useSettingsStore((state) => state.spellingLanguage);
  const extensions = useCustomExtensionsStore((s) => s.extensions);
  type Entry = ExtensionSettingsSearchEntry & {
    section: ExtensionSettingsSection;
  };
  return useMemo<Entry[]>(
    () => [
      {
        id: "install-extension",
        label: "Install from folder",
        searchText: [
          "Manage",
          "Extensions",
          "Custom extensions",
          "Install from folder",
        ],
        section: EXTENSIONS_MANAGE_SECTION_ID,
      },
      {
        id: "sidebar-order",
        label: "Sidebar Order",
        searchText: ["Sidebar Order", "Extensions"],
        section: EXTENSIONS_MANAGE_SECTION_ID,
      },
      ...BUILTIN_EXTENSIONS.flatMap(({ id, settings }) =>
        settings.getSearchEntries(enabled[id]).map(
          (entry): Entry => ({
            ...entry,
            section: enabled[id]
              ? settings.sectionId
              : EXTENSIONS_MANAGE_SECTION_ID,
          }),
        ),
      ),
      ...extensions.flatMap((extension): Entry[] => {
        const { id, manifest } = extension;
        const active = isActiveExtension(extension);
        const section = active
          ? customExtensionSectionId(id)
          : EXTENSIONS_MANAGE_SECTION_ID;
        const name = manifest?.name ?? id;
        const search = [name, id, manifest?.description ?? ""];
        return [
          {
            id: customExtensionSectionId(id),
            label: name,
            searchText: [...search, "Extension"],
            scrollRowId: active ? "extension-overview" : `manage-ext-${id}`,
            section,
          },
          ...(manifest?.settings ?? []).map(
            (field): Entry => ({
              id: `ext:${id}:${field.id}`,
              label: field.label,
              searchText: [
                ...search,
                field.label,
                field.description ?? "",
                ...(field.type === "select" ? field.options : []),
              ],
              section,
              scrollRowId: active ? `field-${field.id}` : `manage-ext-${id}`,
            }),
          ),
        ];
      }),
    ],
    [enabled, spellingLanguage, extensions],
  );
}
