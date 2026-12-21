import { useId, useLayoutEffect } from "react";
import type { KeyboardShortcutActionId } from "@/lib/keyboard-shortcuts";

export interface OpenZoteroQuickCiteDetail {
  initialQuery?: string;
  openTargetBibPicker?: boolean;
  onClose?: () => void;
}

type ExtensionActionId = "zotero-quick-cite";
type Target = "active" | "fallback" | "inactive";
type Owner = {
  enabled: boolean;
  run: (detail?: OpenZoteroQuickCiteDetail) => void;
  target?: Target;
};

// Imperative, window-local actions have no native menu entries.
const owners = new Map<string, Owner & { id: ExtensionActionId }>();

export function useExtensionAction(id: ExtensionActionId, owner: Owner) {
  const key = useId();
  useLayoutEffect(() => {
    owners.set(key, { id, ...owner });
    return () => {
      owners.delete(key);
    };
  }, [key, id, owner]);
  return key;
}

function resolveOwner(id: KeyboardShortcutActionId) {
  const candidates = [...owners.entries()].filter(
    ([, owner]) => owner.id === id,
  );
  const active = candidates.filter(
    ([, owner]) => (owner.target ?? "active") === "active",
  );
  const eligible = active.length
    ? active
    : candidates.filter(([, owner]) => owner.target === "fallback");
  return eligible.length === 1 && eligible[0][1].enabled
    ? eligible[0]
    : undefined;
}

export function canRunExtensionAction(id: KeyboardShortcutActionId) {
  return Boolean(resolveOwner(id));
}

export function runExtensionAction(
  id: ExtensionActionId,
  detail?: OpenZoteroQuickCiteDetail,
  expectedOwner?: string,
): boolean {
  const entry = resolveOwner(id);
  if (!entry || (expectedOwner !== undefined && entry[0] !== expectedOwner))
    return false;
  entry[1].run(detail);
  return true;
}
