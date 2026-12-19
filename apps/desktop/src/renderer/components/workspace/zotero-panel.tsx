import { Hint } from "@/components/ui/tooltip";
import {
  SidebarSectionBody,
  SidebarRow,
  SidebarRowIcon,
} from "./sidebar-layout";
import { useEffect, useState } from "react";
import {
  LoaderIcon,
  RefreshCwIcon,
  LinkIcon,
  FolderIcon,
  LibraryIcon,
} from "lucide-react";
import { useZoteroStore } from "@/stores/zotero-store";
import { useDocumentStore } from "@/stores/document-store";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ZoteroLocalStatus } from "@/lib/zotero-api";

export function ZoteroPanel() {
  const status = useZoteroStore((s) => s.status);
  const projectConfig = useZoteroStore((s) => s.projectConfig);
  const isLoadingStatus = useZoteroStore((s) => s.isLoadingStatus);
  const isLoadingBrowse = useZoteroStore((s) => s.isLoadingBrowse);
  const isSyncing = useZoteroStore((s) => s.isSyncing);
  const error = useZoteroStore((s) => s.error);
  const collections = useZoteroStore((s) => s.collections);
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const initForProject = useZoteroStore((s) => s.initForProject);
  const refreshStatus = useZoteroStore((s) => s.refreshStatus);
  const syncScopeToBib = useZoteroStore((s) => s.syncScopeToBib);

  const [connectDialogOpen, setConnectDialogOpen] = useState(false);

  useEffect(() => {
    if (!window.catalex) return;
    void initForProject(projectRoot);
  }, [initForProject, projectRoot]);

  const connected = Boolean(status?.connected);

  return (
    <div className="flex h-full flex-col">
      <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto">
        {!connected ? (
          <NotConnectedView
            localStatus={status?.localStatus ?? "not_running"}
            isLoading={isLoadingStatus}
            error={error}
            onRetry={() => void refreshStatus()}
            onApiKey={() => setConnectDialogOpen(true)}
          />
        ) : (
          <SidebarSectionBody className="space-y-0.5">
            {error && (
              <div className="mx-2 mb-1 rounded bg-destructive/10 px-2 py-1 text-destructive text-xs">
                {error}
              </div>
            )}

            {isSyncing && (
              <div className="mx-2 mb-0.5 flex items-center gap-1 text-muted-foreground text-xs">
                <LoaderIcon className="size-3 animate-spin" />
                Syncing...
              </div>
            )}

            <SidebarRow asChild className="group">
              <div>
                <SidebarRowIcon className="text-muted-foreground">
                  <LibraryIcon className="size-3.5" />
                </SidebarRowIcon>
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-foreground text-sm">
                    My Library
                  </span>
                  {projectConfig?.targetBibPath && (
                    <p className="truncate text-muted-foreground text-xs leading-none">
                      {projectConfig.targetBibPath}
                    </p>
                  )}
                </div>
                <div className="sidebar-action sidebar-zotero-actions flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                  <Hint content="Sync">
                    <button
                      type="button"
                      className="rounded p-0.5 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground disabled:opacity-30"
                      onClick={() => void syncScopeToBib()}
                      disabled={isSyncing}
                      aria-label="Sync"
                    >
                      {isSyncing ? (
                        <LoaderIcon className="size-3 animate-spin" />
                      ) : (
                        <RefreshCwIcon className="size-3" />
                      )}
                    </button>
                  </Hint>
                </div>
              </div>
            </SidebarRow>

            {collections.length > 0 && (
              <div className="mx-2 my-0.5 border-sidebar-border border-t" />
            )}

            {isLoadingBrowse ? (
              <div className="flex items-center gap-1 px-2 py-1 text-muted-foreground text-xs">
                <LoaderIcon className="size-3 animate-spin" />
                Loading...
              </div>
            ) : (
              collections.map((col) => (
                <SidebarRow
                  key={`${col.libraryId}:${col.key}`}
                  asChild
                  className="group"
                >
                  <div>
                    <SidebarRowIcon className="text-muted-foreground">
                      <FolderIcon className="size-3.5" />
                    </SidebarRowIcon>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-foreground text-sm">
                        {col.name}
                      </span>
                      <p className="text-muted-foreground text-xs leading-none">
                        {col.itemCount} items
                      </p>
                    </div>
                  </div>
                </SidebarRow>
              ))
            )}
          </SidebarSectionBody>
        )}
      </div>

      <ZoteroApiKeyDialog
        open={connectDialogOpen}
        onOpenChange={setConnectDialogOpen}
      />
    </div>
  );
}

// ─── Not Connected View ───

function NotConnectedView({
  localStatus,
  isLoading,
  error,
  onRetry,
  onApiKey,
}: {
  localStatus: ZoteroLocalStatus;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onApiKey: () => void;
}) {
  const hint =
    localStatus === "local_api_disabled"
      ? "Enable Local API in Zotero Settings → Advanced."
      : "Start Zotero to connect locally, or use a Web API key.";

  return (
    <div className="flex flex-col items-center gap-2 px-3 py-4 text-center">
      <div className="flex size-8 items-center justify-center rounded-full bg-muted">
        <LinkIcon className="size-4 text-muted-foreground" />
      </div>
      <p className="text-[11px] text-muted-foreground leading-relaxed">
        {hint}
      </p>
      <div className="flex flex-col items-center gap-1">
        <Button
          size="sm"
          className="h-6 gap-1 text-[11px]"
          onClick={onRetry}
          disabled={isLoading}
        >
          {isLoading ? (
            <LoaderIcon className="size-3 animate-spin" />
          ) : (
            <RefreshCwIcon className="size-3" />
          )}
          Retry
        </Button>
        <button
          type="button"
          className="text-[10px] text-muted-foreground underline"
          onClick={onApiKey}
        >
          Web API key
        </button>
      </div>
      {error && <p className="text-[10px] text-destructive">{error}</p>}
    </div>
  );
}

// ─── API Key Dialog ───

function ZoteroApiKeyDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const saveKey = useZoteroStore((s) => s.saveWebApiKey);
  const isValidating = useZoteroStore((s) => s.isValidating);
  const error = useZoteroStore((s) => s.error);

  const handleConnect = async () => {
    const key = apiKey.trim();
    if (!key) return;
    const success = await saveKey(key);
    if (success) {
      onOpenChange(false);
      setApiKey("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Zotero Web API Key</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-4">
          <p className="text-muted-foreground text-sm">
            Optional fallback when Zotero Desktop is not running locally.
          </p>
          <Input
            type="password"
            placeholder="Zotero API Key"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleConnect();
            }}
            autoFocus
          />
          {error && <p className="text-destructive text-xs">{error}</p>}
          <p className="text-muted-foreground text-xs">
            Create a key at{" "}
            <a
              href="https://www.zotero.org/settings/keys"
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline"
            >
              zotero.org/settings/keys
            </a>
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => void handleConnect()}
            disabled={!apiKey.trim() || isValidating}
          >
            {isValidating ? "Validating..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
