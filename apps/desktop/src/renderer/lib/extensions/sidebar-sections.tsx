import type { LucideIcon } from "lucide-react";
import {
  customExtensionSectionId,
  parseCustomExtensionSectionId,
  type ExtensionSettingsSection,
} from "../../../builtin-extensions";
import type { ProjectRole } from "../../../project-role";
import {
  useCustomExtensionsStore,
  useCustomExtensionSync,
} from "@/stores/custom-extensions-store";
import {
  type InstalledExtensionSummary,
  isActiveExtension,
  resolveExtensionIcon,
} from "./custom-types";
import { CustomExtensionSidebarPanel } from "@/components/workspace/custom-extension-sidebar-panel";
import { type ComponentType, useEffect, useMemo, useState } from "react";
import {
  ZoteroDialog,
  type ZoteroDialogTab,
} from "@/components/workspace/zotero-dialog";
import {
  ZoteroApiKeyDialog,
  ZoteroPanel,
} from "@/components/workspace/zotero-panel";
import { isDesktop } from "@/lib/desktop/bridge";
import { useDocumentStore } from "@/stores/document-store";
import { useZoteroStore } from "@/stores/zotero-store";
import { ZOTERO_EXTENSION } from "./registry";

const DEFAULT_ZOTERO_BODY_HEIGHT = 140;

// The panels and their portaled dialogs share a lifetime. Removing the
// contribution also unregisters its window-local Quick Cite action.
function ZoteroSidebarContent({
  onOpenSettings,
}: {
  onOpenSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ZoteroDialogTab>("cite");
  const [keyOpen, setKeyOpen] = useState(false);
  return (
    <>
      <ZoteroPanel
        onOpenDialog={(next) => {
          setTab(next);
          setOpen(true);
        }}
        onOpenSettings={onOpenSettings}
      />
      <ZoteroDialog
        open={open}
        activeTab={tab}
        onTabChange={setTab}
        onOpenChange={setOpen}
        onOpenApiKeyDialog={() => setKeyOpen(true)}
      />
      <ZoteroApiKeyDialog open={keyOpen} onOpenChange={setKeyOpen} />
    </>
  );
}

const zoteroSection = {
  key: ZOTERO_EXTENSION.id,
  title: ZOTERO_EXTENSION.name,
  Icon: ZOTERO_EXTENSION.icon,
  defaultBodyHeight: DEFAULT_ZOTERO_BODY_HEIGHT,
  Content: ZoteroSidebarContent,
};

export function orderSidebarExtensions<T extends { key: string }>(
  sections: readonly T[],
  savedOrder: readonly string[],
): T[] {
  // The registry persists raw IDs. Namespace custom layout keys so an extension
  // named "files" or "outline" cannot overwrite a core section.
  const ranks = new Map(savedOrder.map((id, index) => [id, index]));
  const rank = (key: string) =>
    ranks.get(parseCustomExtensionSectionId(key) ?? key) ?? savedOrder.length;
  return [...sections].sort((a, b) => rank(a.key) - rank(b.key));
}

// Include disabled panels and retain saved slots whose manifest is temporarily unavailable.
export function mergeSidebarOrder(
  extensions: InstalledExtensionSummary[],
  role: ProjectRole,
  saved: string[],
  visible: string[],
) {
  const ids = extensions
    .filter(
      ({ manifest }) => manifest?.sidebar && manifest.roles.includes(role),
    )
    .map(({ id }) => id);
  if (role === "author") ids.unshift("zotero");
  const base = Array.from(new Set([...ids, ...saved]), (key) => ({ key }));
  const moved = new Set(visible);
  let next = 0;
  return orderSidebarExtensions(base, saved).map(({ key }) =>
    moved.has(key) ? visible[next++] : key,
  );
}

export function customSidebarSections(
  extensions: InstalledExtensionSummary[],
  role: ProjectRole,
) {
  return extensions.filter(isActiveExtension).flatMap(({ id, manifest }) => {
    const { sidebar, roles, name, icon } = manifest;
    return sidebar && roles.includes(role)
      ? [
          {
            key: customExtensionSectionId(id),
            title: sidebar.title ?? name,
            Icon: resolveExtensionIcon(icon),
            defaultBodyHeight: sidebar.defaultHeight,
          },
        ]
      : [];
  });
}

function CustomExtensionSidebarSlot({
  section,
  onOpenSettings,
}: {
  section: ExtensionSettingsSection;
  onOpenSettings: () => void;
}) {
  const id = parseCustomExtensionSectionId(section);
  const extension = useCustomExtensionsStore((s) =>
    s.extensions.find((entry) => entry.id === id),
  );
  return (
    extension && (
      <CustomExtensionSidebarPanel
        key={`${extension.installRevision}:${extension.configRevision}`}
        extension={extension}
        onOpenSettings={onOpenSettings}
      />
    )
  );
}

export interface SidebarExtension {
  key: ExtensionSettingsSection;
  title: string;
  Icon: LucideIcon;
  defaultBodyHeight: number;
  indicator?: "active" | "inactive" | "warning";
  indicatorLabel?: string;
  Content: ComponentType<{
    section: ExtensionSettingsSection;
    onOpenSettings: () => void;
  }>;
}

export function customSidebarContent(
  extensions: InstalledExtensionSummary[],
  role: ProjectRole,
): SidebarExtension[] {
  return customSidebarSections(extensions, role).map((section) => ({
    ...section,
    Content: CustomExtensionSidebarSlot,
  }));
}

// Subscribe in a fixed order, independent of the number of visible panels.
export function useSidebarExtensions(
  projectRoot: string | null,
  interactive: boolean,
  ownerRole?: ProjectRole,
) {
  useCustomExtensionSync();
  const role = useDocumentStore((s) => ownerRole ?? s.projectRole);
  const extensions = useCustomExtensionsStore((s) => s.extensions);
  const order = useCustomExtensionsStore((s) => s.sidebarOrder[role]);
  const supported = ZOTERO_EXTENSION.roles.includes(role);
  const { loaded, enabled } = ZOTERO_EXTENSION.useGlobalStatus();
  const projectEnabled = useZoteroStore((s) => s.projectConfig?.enabled);
  const connected = useZoteroStore((s) => s.status?.connected);
  const init = useZoteroStore((s) => s.initForProject);
  const detach = useZoteroStore((s) => s.detachProject);
  useEffect(() => {
    if (!supported || !interactive || !isDesktop()) return;
    if (projectRoot === null) detach();
    else void init(projectRoot);
  }, [supported, interactive, init, detach, projectRoot]);

  return useMemo(() => {
    const sections = customSidebarContent(extensions, role);
    if (supported && (!loaded || enabled)) {
      const status = !projectEnabled
        ? "disabled"
        : connected
          ? "connected"
          : "disconnected";
      sections.unshift({
        ...zoteroSection,
        indicator: !projectEnabled
          ? "inactive"
          : connected
            ? "active"
            : "warning",
        indicatorLabel: `Zotero ${status}`,
      });
    }
    return orderSidebarExtensions(sections, order);
  }, [
    supported,
    loaded,
    enabled,
    projectEnabled,
    connected,
    extensions,
    role,
    order,
  ]);
}
