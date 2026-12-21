import { useEffect, useMemo, useState } from "react";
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

// Subscribe in a fixed order, independent of the number of visible panels.
export function useSidebarExtensions(
  projectRoot: string | null,
  interactive: boolean,
) {
  const role = useDocumentStore((s) => s.projectRole);
  const supported = ZOTERO_EXTENSION.roles.includes(role);
  const { loaded, enabled } = ZOTERO_EXTENSION.useGlobalStatus();
  const projectEnabled = useZoteroStore((s) => s.projectConfig?.enabled);
  const connected = useZoteroStore((s) => s.status?.connected);
  const init = useZoteroStore((s) => s.initForProject);
  useEffect(() => {
    if (supported && interactive && isDesktop()) void init(projectRoot);
  }, [supported, interactive, init, projectRoot]);

  return useMemo(() => {
    if (!supported || (loaded && !enabled)) return [];
    const indicator = !projectEnabled
      ? "inactive"
      : connected
        ? "active"
        : "warning";
    const status = !projectEnabled
      ? "disabled"
      : connected
        ? "connected"
        : "disconnected";
    return [
      {
        ...zoteroSection,
        indicator,
        indicatorLabel: `Zotero ${status}`,
      } as const,
    ];
  }, [supported, loaded, enabled, projectEnabled, connected]);
}
