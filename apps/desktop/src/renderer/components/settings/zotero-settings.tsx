import { useEffect, useRef, useState } from "react";
import {
  CircleHelpIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Hint } from "@/components/ui/tooltip";
import { ZoteroApiKeyDialog } from "@/components/workspace/zotero-panel";
import { listen } from "@/lib/desktop/event";
import { open as openExternal } from "@/lib/desktop/shell";
import { cn } from "@/lib/utils";
import type { ZoteroStatus } from "@/lib/zotero-api";
import { useZoteroStore } from "@/stores/zotero-store";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import { SettingsSwitch } from "./settings-switch";

const DEFAULT_LOCAL_PORT = 23119;

function formatOverviewStatus(status: ZoteroStatus | null): string {
  if (!status?.connected) return "Not connected";
  if (status.activeTransport === "local") {
    return status.bbtAvailable ? "Local · Better BibTeX" : "Local";
  }
  if (status.activeTransport === "web") {
    return status.webUsername ? `Web · ${status.webUsername}` : "Web API";
  }
  return "Not connected";
}

function formatDisconnectedHint(status: ZoteroStatus | null): string | null {
  if (!status || status.connected) return null;
  if (!status.localEnabled && !status.webEnabled) {
    return "Enable Local API or Web API below";
  }
  if (status.localEnabled && status.localStatus === "local_api_disabled") {
    return "Enable Local API in Zotero → Settings → Advanced";
  }
  if (!status.localEnabled && status.webEnabled && !status.webConfigured) {
    return "Configure a Web API key or enable Local API";
  }
  return "Open Zotero Desktop or add a Web API key";
}

function SettingsHelpTip({
  label,
  content,
}: {
  label: string;
  content: string;
}) {
  return (
    <Hint content={content}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="size-5 rounded-full text-muted-foreground"
        aria-label={label}
      >
        <CircleHelpIcon className="size-3.5" />
      </Button>
    </Hint>
  );
}

export function ZoteroSettings({ onReenabled }: { onReenabled?: () => void }) {
  const status = useZoteroStore((s) => s.status);
  const isLoadingStatus = useZoteroStore((s) => s.isLoadingStatus);
  const error = useZoteroStore((s) => s.error);
  const refreshStatus = useZoteroStore((s) => s.refreshStatus);
  const clearWebApiKey = useZoteroStore((s) => s.clearWebApiKey);
  const updateConnectorSettings = useZoteroStore(
    (s) => s.updateConnectorSettings,
  );
  const clearError = useZoteroStore((s) => s.clearError);
  const [apiKeyOpen, setApiKeyOpen] = useState(false);

  const extensionEnabled = status?.extensionEnabled ?? true;
  const localEnabled = status?.localEnabled ?? true;
  const bbtEnabled = status?.bbtEnabled ?? true;
  const webEnabled = status?.webEnabled ?? true;
  const localPort = status?.localPort ?? DEFAULT_LOCAL_PORT;
  const [portDraft, setPortDraft] = useState(() => String(localPort));
  const [portError, setPortError] = useState<string | null>(null);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    setPortDraft(String(localPort));
    setPortError(null);
  }, [localPort]);

  useEffect(() => {
    if (!extensionEnabled) setApiKeyOpen(false);
  }, [extensionEnabled]);

  useEffect(() => {
    if (!useZoteroStore.getState().isLoadingStatus) void refreshStatus();
    const stop = listen("zotero:config-changed", () => {
      void refreshStatus();
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, [refreshStatus]);

  const commitPortDraft = (rawValue = portDraft) => {
    const trimmed = rawValue.trim();
    if (!/^\d+$/.test(trimmed)) {
      setPortError("Enter a port between 1 and 65535.");
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      setPortError("Enter a port between 1 and 65535.");
      return;
    }
    setPortError(null);
    setPortDraft(String(parsed));
    if (parsed !== localPort) {
      void updateConnectorSettings({ localPort: parsed });
    }
  };

  const handleResetPort = () => {
    setPortError(null);
    setPortDraft(String(DEFAULT_LOCAL_PORT));
    if (localPort !== DEFAULT_LOCAL_PORT) {
      void updateConnectorSettings({ localPort: null });
    }
  };

  const connected = Boolean(status?.connected);
  const overviewLabel = formatOverviewStatus(status);
  const disconnectedHint = formatDisconnectedHint(status);

  return (
    <section aria-label="Zotero settings">
      <div>
        <SettingsGroup title="Overview">
          <SettingsRow id="zotero-extension-enabled" title="Zotero extension">
            <SettingsSwitch
              checked={extensionEnabled}
              label="Enable Zotero extension"
              onCheckedChange={async (next) => {
                const updated = await updateConnectorSettings({
                  extensionEnabled: next,
                });
                if (!extensionEnabled && next && updated?.extensionEnabled)
                  onReenabled?.();
              }}
            />
          </SettingsRow>
          {extensionEnabled && (
            <SettingsRow
              id="zotero-status"
              title="Status"
              contentClassName="flex-wrap gap-3 font-sans"
            >
              <div className="flex min-w-0 flex-col items-end">
                <div className="flex items-center gap-2 text-sm">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      connected
                        ? "bg-emerald-600 dark:bg-emerald-400"
                        : "bg-amber-500 dark:bg-amber-400",
                    )}
                  />
                  <span className="truncate text-foreground">
                    {overviewLabel}
                  </span>
                </div>
                {disconnectedHint && (
                  <span className="text-muted-foreground text-xs">
                    {disconnectedHint}
                  </span>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={isLoadingStatus}
                onClick={() => void refreshStatus()}
              >
                <RefreshCwIcon
                  className={cn("size-3", isLoadingStatus && "animate-spin")}
                />
                <span>Refresh</span>
              </Button>
            </SettingsRow>
          )}
        </SettingsGroup>

        {extensionEnabled ? (
          <>
            <SettingsGroup title="Local (Zotero Desktop)">
              <SettingsRow
                id="zotero-local-api"
                title="Local API"
                titleAction={
                  <SettingsHelpTip
                    label="About Local API"
                    content="Enable in Zotero → Settings → Advanced."
                  />
                }
              >
                <SettingsSwitch
                  checked={localEnabled}
                  label="Enable Zotero Local API"
                  onCheckedChange={(next) =>
                    void updateConnectorSettings({ localEnabled: next })
                  }
                />
              </SettingsRow>

              <SettingsRow
                id="zotero-local-port"
                title="Local port"
                contentClassName="flex-wrap gap-2 font-sans"
              >
                <div className="flex flex-col items-end gap-1">
                  <div className="flex items-center gap-2">
                    {localPort !== DEFAULT_LOCAL_PORT && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-muted-foreground text-xs hover:text-foreground"
                        onClick={handleResetPort}
                      >
                        Reset
                      </Button>
                    )}
                    <span className="font-mono text-muted-foreground text-xs">
                      http://127.0.0.1:
                    </span>
                    <Input
                      type="text"
                      inputMode="numeric"
                      aria-label="Zotero local port"
                      aria-invalid={Boolean(portError)}
                      value={portDraft}
                      onChange={(event) => {
                        skipBlurCommitRef.current = false;
                        setPortDraft(event.target.value);
                        if (portError) setPortError(null);
                      }}
                      onFocus={() => {
                        skipBlurCommitRef.current = false;
                      }}
                      onBlur={() => {
                        if (skipBlurCommitRef.current) {
                          skipBlurCommitRef.current = false;
                          return;
                        }
                        commitPortDraft();
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          skipBlurCommitRef.current =
                            document.activeElement === event.currentTarget;
                          commitPortDraft(event.currentTarget.value);
                          event.currentTarget.blur();
                        } else if (event.key === "Escape") {
                          skipBlurCommitRef.current =
                            document.activeElement === event.currentTarget;
                          setPortDraft(String(localPort));
                          setPortError(null);
                          event.currentTarget.blur();
                        }
                      }}
                      className="h-8 w-20 bg-background text-right font-mono text-xs"
                    />
                  </div>
                  {portError && (
                    <p role="alert" className="text-destructive text-xs">
                      {portError}
                    </p>
                  )}
                </div>
              </SettingsRow>

              <SettingsRow
                id="zotero-bbt"
                title="Better BibTeX"
                contentClassName="flex items-center gap-2.5 font-sans"
                titleAction={
                  <SettingsHelpTip
                    label="About Better BibTeX"
                    content="Optional Zotero plugin for pinned citekeys."
                  />
                }
              >
                {localEnabled &&
                  bbtEnabled &&
                  (status?.bbtAvailable ? (
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
                      <span
                        aria-hidden="true"
                        className="size-2 rounded-full bg-emerald-600 dark:bg-emerald-400"
                      />
                      <span>Detected</span>
                    </span>
                  ) : status?.localAvailable ? (
                    <>
                      <span className="text-muted-foreground text-xs">
                        Not detected
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 gap-1.5 px-2.5 text-xs"
                        onClick={() =>
                          void openExternal(
                            "https://retorque.re/zotero-better-bibtex/",
                          )
                        }
                      >
                        <ExternalLinkIcon className="size-3" />
                        Install
                      </Button>
                    </>
                  ) : null)}
                <SettingsSwitch
                  checked={bbtEnabled}
                  disabled={!localEnabled}
                  label="Use Better BibTeX"
                  onCheckedChange={(next) =>
                    void updateConnectorSettings({ bbtEnabled: next })
                  }
                />
              </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title="Web API">
              <SettingsRow id="zotero-web-api" title="Web API">
                <SettingsSwitch
                  checked={webEnabled}
                  label="Enable Zotero Web API"
                  onCheckedChange={(next) =>
                    void updateConnectorSettings({ webEnabled: next })
                  }
                />
              </SettingsRow>

              <SettingsRow
                id="zotero-web-api-key"
                title="API key"
                contentClassName="flex-wrap gap-2 font-sans"
              >
                <span className="text-muted-foreground text-xs">
                  {status?.webConfigured
                    ? status.webUsername
                      ? `Connected as ${status.webUsername}`
                      : "Configured"
                    : "Not configured"}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setApiKeyOpen(true)}
                >
                  {status?.webConfigured ? "Update…" : "Configure…"}
                </Button>
                {status?.webConfigured && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-muted-foreground text-xs hover:text-destructive"
                    onClick={() => void clearWebApiKey()}
                  >
                    Clear
                  </Button>
                )}
              </SettingsRow>
            </SettingsGroup>
          </>
        ) : (
          <p className="pt-3 text-muted-foreground text-xs leading-relaxed">
            Turn on to show Zotero in the workspace sidebar and connect your
            reference library. Saved settings and project scopes are preserved.
          </p>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-destructive text-xs"
        >
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={clearError}
            className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-destructive/15"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      )}

      <ZoteroApiKeyDialog open={apiKeyOpen} onOpenChange={setApiKeyOpen} />
    </section>
  );
}
