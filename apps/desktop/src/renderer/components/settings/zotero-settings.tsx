import { useEffect, useRef, useState } from "react";
import { ExternalLinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import {
  SettingsInput,
  SettingsAction,
  SettingsUtility,
  SettingsStatus,
  SettingsNotice,
  SettingsIconAction,
} from "./settings-primitives";
import { ZoteroApiKeyDialog } from "@/components/workspace/zotero-panel";
import { open as openExternal } from "@/lib/desktop/shell";
import { cn } from "@/lib/utils";
import { formatZoteroConnectionState } from "@/lib/zotero-scope";
import { useZoteroStore } from "@/stores/zotero-store";
import { AgentToolsGroup } from "./agent-tools-group";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import { SettingsSwitch } from "./settings-switch";

const DEFAULT_LOCAL_PORT = 23119;

export function ZoteroSettings() {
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

  const localEnabled = status?.localEnabled ?? true;
  const bbtEnabled = status?.bbtEnabled ?? true;
  const webEnabled = status?.webEnabled ?? true;
  const localPort = status?.localPort ?? DEFAULT_LOCAL_PORT;
  const mcpEnabled = status?.mcpEnabled ?? true;
  const availableTools = status?.availableTools ?? [];
  const enabledTools = status?.enabledTools ?? [];
  const [portDraft, setPortDraft] = useState(() => String(localPort));
  const [portError, setPortError] = useState<string | null>(null);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    setPortDraft(String(localPort));
    setPortError(null);
  }, [localPort]);

  useEffect(() => {
    if (!useZoteroStore.getState().isLoadingStatus) void refreshStatus();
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
  const { overviewLabel, settingsHint } = formatZoteroConnectionState(status, {
    isLoading: isLoadingStatus,
  });

  return (
    <section aria-label="Zotero settings">
      <div>
        <SettingsGroup title="Overview">
          <SettingsRow
            id="zotero-status"
            title="Status"
            description={settingsHint}
            status={
              <SettingsStatus
                tone={isLoadingStatus ? "busy" : connected ? "good" : "warning"}
              >
                {overviewLabel}
              </SettingsStatus>
            }
          >
            <SettingsAction
              disabled={isLoadingStatus}
              onClick={() => void refreshStatus()}
            >
              <RefreshCwIcon
                className={cn("size-3", isLoadingStatus && "animate-spin")}
              />
              <span>Refresh</span>
            </SettingsAction>
          </SettingsRow>
        </SettingsGroup>
        <SettingsGroup title="Local (Zotero Desktop)">
          <SettingsRow
            id="zotero-local-api"
            title="Local API"
            help="Enable in Zotero → Settings → Advanced."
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
            secondary={
              <SettingsUtility
                disabled={
                  localPort === DEFAULT_LOCAL_PORT &&
                  portDraft === String(DEFAULT_LOCAL_PORT)
                }
                onMouseDown={(event) => event.preventDefault()}
                onClick={handleResetPort}
              >
                Reset
              </SettingsUtility>
            }
            message={
              portError && (
                <p
                  id="zotero-port-error"
                  role="alert"
                  className="text-destructive"
                >
                  {portError}
                </p>
              )
            }
          >
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-muted-foreground text-xs">
                http://127.0.0.1:
              </span>
              <SettingsInput
                mono
                aria-describedby={portError ? "zotero-port-error" : undefined}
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
                className="w-24"
              />
            </div>
          </SettingsRow>

          <SettingsRow
            id="zotero-bbt"
            title="Better BibTeX"
            help="Optional Zotero plugin for pinned citekeys."
          >
            {localEnabled &&
              bbtEnabled &&
              (status?.bbtAvailable ? (
                <SettingsStatus>Detected</SettingsStatus>
              ) : status?.localAvailable ? (
                <>
                  <SettingsStatus tone="muted">Not detected</SettingsStatus>
                  <SettingsAction
                    onClick={() =>
                      void openExternal(
                        "https://retorque.re/zotero-better-bibtex/",
                      )
                    }
                  >
                    <ExternalLinkIcon className="size-3" />
                    Install
                  </SettingsAction>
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
            <SettingsAction onClick={() => setApiKeyOpen(true)}>
              {status?.webConfigured ? "Update…" : "Configure…"}
            </SettingsAction>
            {status?.webConfigured && (
              <SettingsUtility
                className="hover:text-destructive"
                onClick={() => void clearWebApiKey()}
              >
                Clear
              </SettingsUtility>
            )}
          </SettingsRow>
        </SettingsGroup>

        <AgentToolsGroup
          exposeRowId="zotero-mcp"
          toolRowIdPrefix="zotero-tool"
          mcpEnabled={mcpEnabled}
          tools={availableTools}
          enabledTools={enabledTools}
          disabled={isLoadingStatus && !status}
          emptyText={status ? "No tools available." : "Loading tools…"}
          onToggleMcp={(next) =>
            void updateConnectorSettings({ mcpEnabled: next })
          }
          onToggleTool={(name, enabled) =>
            void updateConnectorSettings({ toolToggle: { name, enabled } })
          }
        />
      </div>

      {error && (
        <SettingsNotice
          tone="error"
          callout
          action={
            <SettingsIconAction title="Dismiss error" onClick={clearError}>
              <XIcon />
            </SettingsIconAction>
          }
        >
          <span role="alert" className="wrap-anywhere">
            {error}
          </span>
        </SettingsNotice>
      )}

      <ZoteroApiKeyDialog open={apiKeyOpen} onOpenChange={setApiKeyOpen} />
    </section>
  );
}
