import { useState } from "react";
import {
  CopyIcon,
  ExternalLinkIcon,
  Loader2Icon,
  PlayIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { open as openExternal } from "@/lib/desktop/shell";
import {
  type InstalledExtensionSummary,
  type SidebarAction,
  type SidebarActionResult,
  isActiveExtension,
  isSafeHttpsUrl,
  parseSidebarActionResult,
} from "@/lib/extensions/custom-types";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import {
  SidebarRow,
  SidebarRowIcon,
  SidebarSectionBody,
} from "./sidebar-layout";

const icons = {
  open_settings: SettingsIcon,
  copy_text: CopyIcon,
  open_url: ExternalLinkIcon,
  mcp_tool: PlayIcon,
};

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copied");
  } catch {
    toast.error("Could not copy to the clipboard.");
  }
}

async function openLink(url: string) {
  if (!isSafeHttpsUrl(url)) {
    toast.error("Only HTTPS links are allowed.");
    return;
  }
  try {
    await openExternal(url);
  } catch {
    toast.error("Could not open link.");
  }
}

export function CustomExtensionSidebarPanel({
  extension,
  onOpenSettings,
}: {
  extension: InstalledExtensionSummary;
  onOpenSettings: () => void;
}) {
  const invoke = useCustomExtensionsStore((s) => s.invokeSidebarAction);
  const [running, setRunning] = useState<number | null>(null);
  const [result, setResult] = useState<SidebarActionResult | null>(null);
  const [error, setError] = useState("");
  if (!isActiveExtension(extension) || !extension.manifest.sidebar) return null;

  function clear() {
    setResult(null);
    setError("");
  }

  async function run(action: SidebarAction, index: number) {
    switch (action.type) {
      case "open_settings":
        return onOpenSettings();
      case "copy_text":
        return copy(action.text);
      case "open_url":
        return openLink(action.url);
      case "mcp_tool":
        if (running !== null) return;
        clear();
        setRunning(index);
        try {
          const raw = await invoke(
            extension.id,
            index,
            extension.installRevision,
          );
          setResult(parseSidebarActionResult(raw));
        } catch (e) {
          setError(
            String(e instanceof Error ? e.message : e).slice(0, 500) ||
              "Tool call failed.",
          );
        } finally {
          setRunning(null);
        }
    }
  }

  return (
    <SidebarSectionBody className="app-scrollbar h-full min-w-0 space-y-0.5 overflow-y-auto overflow-x-hidden font-sans">
      {extension.manifest.sidebar.items.map((item, index) => {
        if (item.type === "status")
          return (
            <SidebarRow
              key={index}
              asChild
              className="justify-between text-xs hover:bg-transparent"
            >
              <div>
                <span
                  className="truncate text-muted-foreground"
                  title={item.label}
                >
                  {item.label}
                </span>
                <span className="max-w-[60%] truncate" title={item.value}>
                  {item.value}
                </span>
              </div>
            </SidebarRow>
          );
        const Icon = running === index ? Loader2Icon : icons[item.action.type];
        return (
          <SidebarRow
            key={index}
            onClick={() => void run(item.action, index)}
            disabled={running !== null && item.action.type === "mcp_tool"}
            aria-busy={running === index}
          >
            <SidebarRowIcon className="text-muted-foreground">
              <Icon
                className={
                  running === index ? "size-3.5 animate-spin" : "size-3.5"
                }
              />
            </SidebarRowIcon>
            <span className="truncate">{item.label}</span>
          </SidebarRow>
        );
      })}
      {(result || error) && (
        <div className="border-sidebar-border border-t" aria-live="polite">
          <SidebarRow
            asChild
            className="justify-between text-muted-foreground text-xs hover:bg-transparent"
          >
            <div>
              {error ? (
                <span role="alert" className="wrap-anywhere text-destructive">
                  {error}
                </span>
              ) : (
                <span className="truncate" title={result?.status}>
                  {result?.status || "Result"}
                </span>
              )}
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Clear"
                onClick={clear}
              >
                <XIcon />
              </Button>
            </div>
          </SidebarRow>
          {result?.items?.length
            ? result.items.map(
                ({ title, subtitle, badge, copyText, url }, index) => (
                  <SidebarRow key={index} asChild className="gap-1">
                    <div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate" title={title}>
                            {title}
                          </span>
                          {badge && (
                            <span
                              className="max-w-[40%] shrink-0 truncate rounded bg-sidebar-accent px-1 text-[11px] text-muted-foreground"
                              title={badge}
                            >
                              {badge}
                            </span>
                          )}
                        </div>
                        {subtitle && (
                          <p
                            className="truncate text-muted-foreground text-xs"
                            title={subtitle}
                          >
                            {subtitle}
                          </p>
                        )}
                      </div>
                      {copyText && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label="Copy"
                          onClick={() => void copy(copyText)}
                        >
                          <CopyIcon />
                        </Button>
                      )}
                      {url && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label="Open"
                          title={url}
                          onClick={() => void openLink(url)}
                        >
                          <ExternalLinkIcon />
                        </Button>
                      )}
                    </div>
                  </SidebarRow>
                ),
              )
            : result?.text && (
                <p className="wrap-anywhere whitespace-pre-wrap px-[var(--sidebar-inset)] pb-1 text-xs">
                  {result.text}
                </p>
              )}
          {result?.items && result.totalItems !== undefined && (
            <p className="px-[var(--sidebar-inset)] py-1 text-[11px] text-muted-foreground">
              Showing {result.items.length} of {result.totalItems} items
            </p>
          )}
        </div>
      )}
    </SidebarSectionBody>
  );
}
