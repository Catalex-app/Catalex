// @vitest-environment jsdom
import "@/__tests__/mocks/desktop";
import { useZoteroStore } from "@/stores/zotero-store";
import type { ZoteroStatus } from "@/lib/zotero-api";
import { describe, expect, it, vi } from "vitest";
import {
  BUILTIN_EXTENSION_META,
  isBuiltinExtensionSectionId,
} from "../../../builtin-extensions";
import { KEYBOARD_SHORTCUT_ACTIONS } from "@/lib/keyboard-shortcuts";
import {
  BUILTIN_EXTENSIONS,
  extensionSupportsRole,
  ensureAllExtensionStatusesLoaded,
  isExtensionGloballyEnabled,
  getBuiltinExtension,
  getBuiltinExtensionBySettingsSection,
} from "./registry";

describe("built-in extensions", () => {
  it("keeps metadata, sections and shortcut ownership unique and consistent", () => {
    for (const ids of [
      BUILTIN_EXTENSIONS.map((entry) => entry.id),
      BUILTIN_EXTENSIONS.map((entry) => entry.settings.sectionId),
      BUILTIN_EXTENSIONS.flatMap((entry) => entry.shortcutIds),
    ])
      expect(new Set(ids).size).toBe(ids.length);
    expect(BUILTIN_EXTENSIONS).toHaveLength(BUILTIN_EXTENSION_META.length);
    for (const meta of BUILTIN_EXTENSION_META) {
      const extension = getBuiltinExtension(meta.id);
      expect(extension).toMatchObject(meta);
      expect(isBuiltinExtensionSectionId(meta.settingsSectionId)).toBe(true);
      expect(getBuiltinExtensionBySettingsSection(meta.settingsSectionId)).toBe(
        extension,
      );
      expect(extension.shortcutIds).toEqual(
        KEYBOARD_SHORTCUT_ACTIONS.filter(
          (action) => action.extensionId === meta.id,
        ).map((action) => action.id),
      );
    }
    expect(getBuiltinExtensionBySettingsSection("unknown")).toBeUndefined();
    expect(isBuiltinExtensionSectionId("unknown")).toBe(false);
    expect(extensionSupportsRole("zotero", "author")).toBe(true);
    expect(extensionSupportsRole("zotero", "reviewer")).toBe(false);
  });

  it("distinguishes unloaded and disabled, and avoids redundant status requests", async () => {
    const original = useZoteroStore.getState();
    const refreshStatus = vi.fn(async () => null);
    const extension = getBuiltinExtension("zotero");
    try {
      useZoteroStore.setState({
        status: null,
        isLoadingStatus: true,
        refreshStatus,
      });
      expect(extension.getGlobalStatus()).toEqual({
        loaded: false,
        enabled: false,
      });
      await ensureAllExtensionStatusesLoaded();
      expect(refreshStatus).not.toHaveBeenCalled();
      useZoteroStore.setState({ isLoadingStatus: false });
      await ensureAllExtensionStatusesLoaded();
      useZoteroStore.setState({
        status: { extensionEnabled: false } as ZoteroStatus,
      });
      await ensureAllExtensionStatusesLoaded();
      expect(refreshStatus).toHaveBeenCalledOnce();
      expect(extension.getGlobalStatus()).toEqual({
        loaded: true,
        enabled: false,
      });
      expect(isExtensionGloballyEnabled("zotero")).toBe(false);
      useZoteroStore.setState({
        status: { extensionEnabled: true } as ZoteroStatus,
      });
      expect(isExtensionGloballyEnabled("zotero")).toBe(true);
    } finally {
      useZoteroStore.setState(original);
    }
  });

  it("redirects disabled sub-settings to the enable switch", () => {
    const { settings } = getBuiltinExtension("zotero");
    expect(settings.getSearchEntries(true)).toHaveLength(7);
    for (const entry of settings.getSearchEntries(true))
      expect(entry.scrollRowId).toBe(entry.id);
    for (const entry of settings.getSearchEntries(false))
      expect(entry.scrollRowId).toBe(settings.enableRowId);
  });
});
