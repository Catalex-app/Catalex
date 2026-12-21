import { useEffect, useMemo, useState } from "react";
import {
  AtSignIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeIcon,
  FilterIcon,
  Link2Icon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ShortcutKeys } from "@/components/ui/kbd";
import { Hint } from "@/components/ui/tooltip";
import { open as openExternal } from "@/lib/desktop/shell";
import {
  formatKeyboardShortcutParts,
  resolveKeyboardShortcut,
} from "@/lib/keyboard-shortcuts";
import { cn } from "@/lib/utils";
import {
  formatZoteroConnectionState,
  formatZoteroScopeSummary,
} from "@/lib/zotero-scope";
import { useSettingsStore } from "@/stores/settings-store";
import { useZoteroStore } from "@/stores/zotero-store";
import {
  SidebarRow,
  SidebarRowIcon,
  SidebarSectionBody,
  SidebarToggleRow,
} from "./sidebar-layout";
import type { ZoteroDialogTab } from "./zotero-dialog";

export function ZoteroPanel({
  onOpenDialog,
  onOpenSettings,
}: {
  onOpenDialog: (tab: ZoteroDialogTab) => void;
  onOpenSettings: () => void;
}) {
  const status = useZoteroStore((s) => s.status);
  const projectConfig = useZoteroStore((s) => s.projectConfig);
  const libraries = useZoteroStore((s) => s.libraries);
  const collections = useZoteroStore((s) => s.collections);
  const isLoadingStatus = useZoteroStore((s) => s.isLoadingStatus);
  const error = useZoteroStore((s) => s.error);
  const setProjectEnabled = useZoteroStore((s) => s.setProjectEnabled);
  const refreshStatus = useZoteroStore((s) => s.refreshStatus);
  const refreshBrowse = useZoteroStore((s) => s.refreshBrowse);
  const clearError = useZoteroStore((s) => s.clearError);
  const shortcutOverrides = useSettingsStore(
    (s) => s.keyboardShortcutOverrides,
  );

  const enabled = Boolean(projectConfig?.enabled);
  const connected = Boolean(status?.connected);
  const scopeSummary = useMemo(
    () =>
      formatZoteroScopeSummary(projectConfig?.scope, libraries, collections),
    [projectConfig?.scope, libraries, collections],
  );
  const quickCiteShortcutParts = useMemo(
    () =>
      formatKeyboardShortcutParts(
        resolveKeyboardShortcut(shortcutOverrides, "zotero-quick-cite"),
      ),
    [shortcutOverrides],
  );
  const state = formatZoteroConnectionState(status, {
    isLoading: isLoadingStatus,
  });
  const sourceTitle = connected
    ? state.sourceLabel
    : (state.sidebarHint ?? (state.dialogDescription || state.overviewLabel));

  const handleRetry = async () => {
    const nextStatus = await refreshStatus();
    if (nextStatus?.connected) {
      await refreshBrowse();
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto">
        <SidebarSectionBody className="space-y-0.5">
          <SidebarToggleRow
            label="Enable Zotero"
            Icon={EyeIcon}
            checked={enabled}
            onCheckedChange={(next) => void setProjectEnabled(next)}
          />

          <SidebarRow
            disabled={!enabled || !connected}
            onClick={() => onOpenDialog("scope")}
            aria-label={`Zotero scope: ${scopeSummary}`}
          >
            <SidebarRowIcon className="text-foreground">
              <FilterIcon className="size-4" />
            </SidebarRowIcon>
            <span className="min-w-0 flex-1 truncate text-xs">
              <span className="text-foreground">Scope</span>
              <span className="text-muted-foreground"> · {scopeSummary}</span>
            </span>
            <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground/70" />
          </SidebarRow>

          <SidebarRow
            disabled={!enabled || !connected}
            onClick={() => onOpenDialog("cite")}
            aria-label="Cite and browse Zotero"
          >
            <SidebarRowIcon className="text-foreground">
              <AtSignIcon className="size-4" />
            </SidebarRowIcon>
            <span className="min-w-0 flex-1 truncate text-foreground text-xs">
              Cite & browse
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <ShortcutKeys variant="soft" keys={quickCiteShortcutParts} />
              <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground/70" />
            </span>
          </SidebarRow>

          <SidebarRow asChild>
            <div data-zotero-connection-row>
              <SidebarRowIcon className="text-foreground">
                <Link2Icon className="size-4" />
              </SidebarRowIcon>
              <span
                className="min-w-0 flex-1 truncate text-xs"
                title={sourceTitle}
                role="group"
                aria-label={`Source · ${state.compactLabel}${state.sidebarHint ? `, ${state.sidebarHint}` : ""}`}
              >
                <span className="text-foreground">Source</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {state.compactLabel}
                </span>
                {!connected && state.sidebarHint && (
                  <span className="block truncate text-[10px] text-muted-foreground leading-3">
                    {state.sidebarHint}
                  </span>
                )}
              </span>
              {!connected && (
                <Hint content="Retry connection">
                  <button
                    type="button"
                    aria-label="Retry Zotero connection"
                    disabled={isLoadingStatus}
                    onClick={() => void handleRetry()}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground disabled:opacity-50"
                  >
                    <RefreshCwIcon
                      className={cn(
                        "size-3",
                        isLoadingStatus && "animate-spin",
                      )}
                    />
                  </button>
                </Hint>
              )}
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-5 px-1.5 text-[10px]"
                onClick={onOpenSettings}
              >
                Manage
              </Button>
            </div>
          </SidebarRow>

          {error && (
            <div className="px-[var(--sidebar-inset)] pt-1">
              <ZoteroErrorNotice error={error} onDismiss={clearError} />
            </div>
          )}
        </SidebarSectionBody>
      </div>
    </div>
  );
}

function ZoteroErrorNotice({
  error,
  onDismiss,
}: {
  error: string;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive leading-snug"
    >
      <span className="min-w-0 flex-1 break-words">{error}</span>
      <button
        type="button"
        aria-label="Dismiss Zotero error"
        onClick={onDismiss}
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded text-destructive/80 hover:bg-destructive/15 hover:text-destructive"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

// ─── Web API Key Dialog ───

export function ZoteroApiKeyDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const saveKey = useZoteroStore((s) => s.saveWebApiKey);
  const clearError = useZoteroStore((s) => s.clearError);
  const isValidating = useZoteroStore((s) => s.isValidating);
  const error = useZoteroStore((s) => s.error);

  useEffect(() => {
    if (open) clearError();
    else setApiKey("");
  }, [open, clearError]);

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
          <DialogDescription>
            Optional fallback when Zotero Desktop is not running locally.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <Input
            type="password"
            placeholder="Zotero API Key"
            aria-label="Zotero API Key"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleConnect();
            }}
            className="bg-background"
            autoFocus
          />
          {error && <p className="text-destructive text-xs">{error}</p>}
          <p className="text-muted-foreground text-xs">
            Create a key at{" "}
            <button
              type="button"
              className="inline-flex items-center gap-0.5 text-primary underline hover:text-primary/80"
              onClick={() =>
                void openExternal("https://www.zotero.org/settings/keys")
              }
            >
              zotero.org/settings/keys
              <ExternalLinkIcon className="size-3" />
            </button>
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
            {isValidating ? "Validating…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
