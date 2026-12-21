import {
  canRunExtensionAction,
  runExtensionAction,
} from "@/lib/extensions/actions";
import { getBuiltinExtension } from "@/lib/extensions/registry";
import { useHistoryWorkspaceStore } from "@/stores/history-workspace-store";
import { saveFile } from "@/lib/save-file";
import { useAppActions } from "./use-app-actions";
import { useEffect } from "react";
import { invoke } from "@/lib/desktop/core";
import {
  resetAppZoom,
  shouldHandleAppZoomShortcut,
  zoomInApp,
  zoomOutApp,
} from "@/lib/app-zoom";
import {
  getKeyboardShortcutActionForEvent,
  type KeyboardShortcutAction,
  resolveKeyboardShortcut,
  matchesKeyboardShortcut,
} from "@/lib/keyboard-shortcuts";
import { useSettingsStore } from "@/stores/settings-store";
import { useDocumentStore } from "@/stores/document-store";

const zoomActions = [
  { id: "zoom-in", label: "Zoom In", run: zoomInApp },
  { id: "zoom-out", label: "Zoom Out", run: zoomOutApp },
  { id: "zoom-reset", label: "Reset Zoom", run: resetAppZoom },
] as const;

export function useAppZoomShortcuts() {
  useAppActions(
    zoomActions.map((action, order) => ({
      ...action,
      menu: { group: "View", section: 2, order },
    })),
  );
  const keyboardShortcutOverrides = useSettingsStore(
    (state) => state.keyboardShortcutOverrides,
  );

  useEffect(() => {
    const handleZoomKeyDown = (e: KeyboardEvent) => {
      const zoomAction = (["zoom-in", "zoom-out", "zoom-reset"] as const).find(
        (actionId) =>
          matchesKeyboardShortcut(
            e,
            resolveKeyboardShortcut(keyboardShortcutOverrides, actionId),
          ),
      );
      if (!zoomAction || !shouldHandleAppZoomShortcut(e.target)) {
        return;
      }

      e.preventDefault();

      zoomActions
        .find((action) => action.id === zoomAction)
        ?.run()
        .catch(console.error);
    };

    document.addEventListener("keydown", handleZoomKeyDown, true);
    return () =>
      document.removeEventListener("keydown", handleZoomKeyDown, true);
  }, [keyboardShortcutOverrides]);
}

function isActionEligible(action: KeyboardShortcutAction) {
  if (action.roles) {
    const { projectRoot, projectRole } = useDocumentStore.getState();
    if (projectRoot === null || !action.roles.includes(projectRole))
      return false;
  }
  if (!action.extensionId) return true;
  const { loaded, enabled } = getBuiltinExtension(
    action.extensionId,
  ).getGlobalStatus();
  return (
    (!loaded || enabled) &&
    canRunExtensionAction(action.id) &&
    !useHistoryWorkspaceStore.getState().isOpen &&
    !document.querySelector('[role="dialog"][data-state="open"]')
  );
}

export function useKeyboardShortcuts(enableWorkspaceShortcuts = true) {
  useAppZoomShortcuts();
  const keyboardShortcutOverrides = useSettingsStore(
    (state) => state.keyboardShortcutOverrides,
  );
  useEffect(() => {
    if (!enableWorkspaceShortcuts) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const action = getKeyboardShortcutActionForEvent(
        e,
        keyboardShortcutOverrides,
        isActionEligible,
      );
      if (!action) return;

      if (action === "save-file") {
        e.preventDefault();
        void saveFile();
        return;
      }

      if (action === "new-window") {
        e.preventDefault();
        invoke("create_new_window").catch(console.error);
        return;
      }

      if (action === "open-settings") {
        e.preventDefault();
        invoke("open_settings_window").catch(console.error);
        return;
      }

      if (action === "zotero-quick-cite") {
        if (runExtensionAction(action)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }

      if (action === "toggle-debug-panel") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("toggle-debug-panel"));
      }
    };

    // Capture before CodeMirror's defaultKeymap (e.g. Mod-Shift-k deleteLine).
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [enableWorkspaceShortcuts, keyboardShortcutOverrides]);
}
