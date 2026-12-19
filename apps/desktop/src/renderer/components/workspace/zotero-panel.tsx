import { useEffect, useMemo, useState } from "react";
import {
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  LibraryIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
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
import { Kbd } from "@/components/ui/kbd";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PopupHeader, PopupSeparator } from "@/components/ui/popup-surface";
import { Hint } from "@/components/ui/tooltip";
import { open as openExternal } from "@/lib/desktop/shell";
import {
  formatKeyboardShortcut,
  resolveKeyboardShortcut,
} from "@/lib/keyboard-shortcuts";
import { cn } from "@/lib/utils";
import {
  formatZoteroScopeSummary,
  formatZoteroSyncToast,
} from "@/lib/zotero-scope";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";
import { useSettingsStore } from "@/stores/settings-store";
import {
  normalizeRelativeBibPath,
  resolveTargetBibPath,
  useZoteroStore,
} from "@/stores/zotero-store";
import {
  SidebarRow,
  SidebarRowIcon,
  SidebarSectionAction,
  SidebarSectionBody,
} from "./sidebar-layout";
import { ZoteroScopePopover } from "./zotero-scope-popover";

export function ZoteroPanel({
  onOpenQuickCite,
  onOpenApiKeyDialog,
}: {
  onOpenQuickCite: () => void;
  onOpenApiKeyDialog: () => void;
}) {
  const status = useZoteroStore((s) => s.status);
  const projectConfig = useZoteroStore((s) => s.projectConfig);
  const libraries = useZoteroStore((s) => s.libraries);
  const collections = useZoteroStore((s) => s.collections);
  const isLoadingStatus = useZoteroStore((s) => s.isLoadingStatus);
  const isSyncing = useZoteroStore((s) => s.isSyncing);
  const error = useZoteroStore((s) => s.error);
  const setProjectEnabled = useZoteroStore((s) => s.setProjectEnabled);
  const refreshStatus = useZoteroStore((s) => s.refreshStatus);
  const refreshBrowse = useZoteroStore((s) => s.refreshBrowse);
  const setTargetBibPath = useZoteroStore((s) => s.setTargetBibPath);
  const syncScopeToBib = useZoteroStore((s) => s.syncScopeToBib);
  const clearError = useZoteroStore((s) => s.clearError);

  const files = useDocumentStore((s) => s.files);
  const shortcutOverrides = useSettingsStore(
    (s) => s.keyboardShortcutOverrides,
  );

  const enabled = Boolean(projectConfig?.enabled);
  const connected = Boolean(status?.connected);
  const resolvedBibPath = useMemo(
    () => resolveTargetBibPath(projectConfig?.targetBibPath, files),
    [projectConfig?.targetBibPath, files],
  );
  const scopeSummary = useMemo(
    () =>
      formatZoteroScopeSummary(projectConfig?.scope, libraries, collections),
    [projectConfig?.scope, libraries, collections],
  );
  const quickCiteShortcut = useMemo(
    () =>
      formatKeyboardShortcut(
        resolveKeyboardShortcut(shortcutOverrides, "zotero-quick-cite"),
      ),
    [shortcutOverrides],
  );

  const handleSync = async () => {
    const result = await syncScopeToBib();
    if (result) {
      toast.success(formatZoteroSyncToast(resolvedBibPath, result));
    }
  };

  const handleRetry = async () => {
    const nextStatus = await refreshStatus();
    if (nextStatus?.connected) {
      await refreshBrowse();
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto">
        {!enabled ? (
          <SidebarSectionBody className="px-[var(--sidebar-inset)] py-2">
            <div className="flex flex-col items-start gap-2 px-1">
              <p className="text-muted-foreground text-xs leading-snug">
                Zotero is off for this project.
              </p>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void setProjectEnabled(true)}
              >
                Enable
              </Button>
            </div>
          </SidebarSectionBody>
        ) : !connected ? (
          <SidebarSectionBody className="px-[var(--sidebar-inset)] py-2">
            <div className="space-y-2 px-1">
              <div className="space-y-0.5">
                <p className="font-medium text-foreground text-xs">
                  {status?.localStatus === "local_api_disabled"
                    ? "Local API disabled"
                    : "Zotero not running"}
                </p>
                <p className="text-[11px] text-muted-foreground leading-snug">
                  {status?.localStatus === "local_api_disabled"
                    ? "Enable in Zotero → Settings → Advanced"
                    : "Open Zotero Desktop or add a Web API key"}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleRetry()}
                  disabled={isLoadingStatus}
                >
                  <RefreshCwIcon
                    className={cn("size-3", isLoadingStatus && "animate-spin")}
                  />
                  Retry
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={onOpenApiKeyDialog}
                >
                  Web API key
                </Button>
              </div>
              {error && (
                <ZoteroErrorNotice error={error} onDismiss={clearError} />
              )}
            </div>
          </SidebarSectionBody>
        ) : (
          <SidebarSectionBody className="space-y-0.5">
            <SidebarRow
              onClick={onOpenQuickCite}
              aria-label="Cite & browse Zotero"
            >
              <SidebarRowIcon className="text-muted-foreground">
                <SearchIcon className="size-3.5" />
              </SidebarRowIcon>
              <span className="min-w-0 flex-1 truncate text-foreground text-xs">
                Cite &amp; browse
              </span>
              {quickCiteShortcut ? (
                <Kbd className="h-4 border-sidebar-border/80 bg-muted/50 px-1 text-[10px] text-muted-foreground shadow-none">
                  {quickCiteShortcut}
                </Kbd>
              ) : null}
            </SidebarRow>

            <ZoteroScopePopover>
              <SidebarRow aria-label={`Zotero scope: ${scopeSummary}`}>
                <SidebarRowIcon className="text-muted-foreground">
                  <LibraryIcon className="size-3.5" />
                </SidebarRowIcon>
                <span className="min-w-0 flex-1 truncate text-xs">
                  <span className="text-foreground">Scope</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {scopeSummary}
                  </span>
                </span>
                <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground/70" />
              </SidebarRow>
            </ZoteroScopePopover>

            <SidebarRow asChild className="group gap-1">
              <div>
                <TargetBibPopover
                  resolvedBibPath={resolvedBibPath}
                  configuredBibPath={projectConfig?.targetBibPath ?? null}
                  files={files}
                  onSelectBibPath={(path) => void setTargetBibPath(path)}
                />
                <Hint
                  content={
                    isSyncing
                      ? "Syncing bibliography…"
                      : `Sync scope to ${resolvedBibPath}`
                  }
                >
                  <SidebarSectionAction
                    icon={RefreshCwIcon}
                    aria-label="Sync Zotero scope to bibliography"
                    disabled={isSyncing}
                    className={cn(
                      "shrink-0 text-muted-foreground transition-opacity",
                      isSyncing
                        ? "opacity-100 [&_svg]:animate-spin"
                        : "opacity-70 group-focus-within:opacity-100 group-hover:opacity-100",
                    )}
                    onClick={() => void handleSync()}
                  />
                </Hint>
              </div>
            </SidebarRow>

            {error && (
              <div className="px-[var(--sidebar-inset)] pt-1">
                <ZoteroErrorNotice error={error} onDismiss={clearError} />
              </div>
            )}
          </SidebarSectionBody>
        )}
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

function TargetBibPopover({
  resolvedBibPath,
  configuredBibPath,
  files,
  onSelectBibPath,
}: {
  resolvedBibPath: string;
  configuredBibPath: string | null;
  files: Pick<ProjectFile, "relativePath" | "type">[];
  onSelectBibPath: (path: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);

  const projectBibFiles = useMemo(() => {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const file of files) {
      if (
        file.type === "bib" ||
        file.relativePath.toLowerCase().endsWith(".bib")
      ) {
        const normalized = normalizeRelativeBibPath(file.relativePath);
        if (normalized && !seen.has(normalized)) {
          seen.add(normalized);
          paths.push(normalized);
        }
      }
    }
    return paths.sort((a, b) => {
      const aNested = a.includes("/");
      const bNested = b.includes("/");
      if (aNested !== bNested) return aNested ? 1 : -1;
      return a.localeCompare(b, undefined, { sensitivity: "base" });
    });
  }, [files]);

  const resolvedExists = projectBibFiles.includes(resolvedBibPath);

  useEffect(() => {
    if (!open) {
      setCustomInput("");
      setInputError(null);
    }
  }, [open]);

  const handleSubmitCustom = (event: React.FormEvent) => {
    event.preventDefault();
    const raw = customInput.trim();
    if (!raw) return;
    const withExt = raw.toLowerCase().endsWith(".bib") ? raw : `${raw}.bib`;
    const normalized = normalizeRelativeBibPath(withExt);
    if (!normalized) {
      setInputError("Enter a valid relative .bib path.");
      return;
    }
    setInputError(null);
    onSelectBibPath(normalized);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Target bibliography: ${resolvedBibPath}`}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <SidebarRowIcon className="text-muted-foreground">
            <BookOpenIcon className="size-3.5" />
          </SidebarRowIcon>
          <span className="min-w-0 truncate font-mono text-[11px] text-foreground">
            {resolvedBibPath}
          </span>
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground/70" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        aria-label="Target bibliography file"
        className="w-64 p-0"
      >
        <PopupHeader>
          <BookOpenIcon className="size-3.5 text-muted-foreground" />
          <span>Target .bib</span>
        </PopupHeader>

        <div className="app-scrollbar max-h-48 space-y-0.5 overflow-y-auto px-1.5 py-1.5">
          {projectBibFiles.map((bibPath) => {
            const active = bibPath === resolvedBibPath;
            return (
              <button
                key={bibPath}
                type="button"
                onClick={() => {
                  onSelectBibPath(bibPath);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-xs transition-colors hover:bg-accent/70",
                  active && "bg-accent/60 font-medium text-foreground",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{bibPath}</span>
                {active && (
                  <CheckIcon className="size-3.5 shrink-0 text-foreground" />
                )}
              </button>
            );
          })}
          {!resolvedExists && (
            <button
              type="button"
              onClick={() => {
                onSelectBibPath(resolvedBibPath);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-md bg-accent/60 px-2 py-1.5 text-left font-medium font-mono text-foreground text-xs transition-colors hover:bg-accent"
            >
              <span className="min-w-0 flex-1 truncate">{resolvedBibPath}</span>
              <span className="shrink-0 font-normal font-sans text-[10px] text-muted-foreground">
                new
              </span>
              <CheckIcon className="size-3.5 shrink-0 text-foreground" />
            </button>
          )}
        </div>

        <PopupSeparator className="my-0" />

        <form onSubmit={handleSubmitCustom} className="space-y-1.5 p-2">
          <div className="flex items-center gap-1.5">
            <Input
              value={customInput}
              onChange={(e) => {
                setCustomInput(e.target.value);
                if (inputError) setInputError(null);
              }}
              placeholder="bib/references.bib"
              aria-label="Custom .bib path"
              className="h-7 bg-background font-mono text-xs"
            />
            <Button
              type="submit"
              size="xs"
              variant="secondary"
              disabled={!customInput.trim()}
            >
              Set
            </Button>
          </div>
          {inputError && (
            <p className="text-[11px] text-destructive">{inputError}</p>
          )}
          {configuredBibPath && (
            <button
              type="button"
              className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
              onClick={() => {
                onSelectBibPath(null);
                setOpen(false);
              }}
            >
              Reset to automatic target
            </button>
          )}
        </form>
      </PopoverContent>
    </Popover>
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
