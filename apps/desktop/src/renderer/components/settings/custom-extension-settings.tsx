import { toast } from "sonner";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  SettingsAction,
  SettingsUtility,
  SettingsInput,
  SettingsInputAction,
  SettingsNotice,
  SettingsStatus,
} from "./settings-primitives";
import type {
  ExtensionManifest,
  ExtensionSettings,
  InstalledExtensionSummary,
  SettingFieldDef,
} from "@/lib/extensions/custom-types";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { AgentToolsGroup } from "./agent-tools-group";
import { roleLabel, useExtensionActions } from "./extensions-manage";
import { SettingsDropdown } from "./settings-dropdown";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import { SettingsSwitch } from "./settings-switch";

function SettingControl({
  id,
  field,
  settings,
  onSaved,
}: {
  id: string;
  field: SettingFieldDef;
  settings: ExtensionSettings;
  onSaved: (next: unknown) => void;
}) {
  const { id: key, label } = field;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const value = Object.prototype.hasOwnProperty.call(settings.values, key)
    ? settings.values[key]
    : undefined;
  const saved = settings.secretKeysSet.includes(key);
  const { setSecret, clearSecret, updateSettings } =
    useCustomExtensionsStore.getState();
  async function save(next: string | number | boolean | null) {
    if (
      field.type === "secret" &&
      typeof next === "string" &&
      new TextEncoder().encode(next.trim()).length < 4
    )
      return setError("Secret must be at least 4 characters.");
    setBusy(true);
    setError("");
    try {
      if (field.type === "secret") {
        if (next === null) await clearSecret(id, key);
        else await setSecret(id, key, String(next));
      } else await updateSettings(id, { [key]: next });
      setDraft(null);
      onSaved(field.type === "secret" ? next !== null : next);
    } catch (e) {
      if (!mounted.current)
        return toast.error("Could not save extension settings.");
      setError(
        field.type === "secret" ? "Could not update secret." : String(e),
      );
    } finally {
      setBusy(false);
    }
  }
  function commit() {
    if (draft === null || busy) return;
    if (field.type === "number") {
      const n = Number(draft);
      if (!draft.trim() || !Number.isFinite(n))
        return setError("Enter a number.");
      if (field.min !== undefined && n < field.min)
        return setError(`Minimum is ${field.min}.`);
      if (field.max !== undefined && n > field.max)
        return setError(`Maximum is ${field.max}.`);
      void save(n);
    } else if (field.type === "string") void save(draft);
  }
  function edit(text: string | null) {
    setDraft(text);
    setError("");
  }
  return (
    <SettingsRow
      id={`field-${key}`}
      title={label}
      className="[&>div:first-child]:flex-1"
      description={field.description}
      status={field.type === "secret" && (saved ? "Saved" : "Not saved")}
      message={
        error && (
          <span role="alert" className="wrap-anywhere text-destructive">
            {error}
          </span>
        )
      }
    >
      {field.type === "boolean" ? (
        <SettingsSwitch
          label={label}
          disabled={busy}
          checked={value === true}
          onCheckedChange={(next) => void save(next)}
        />
      ) : field.type === "select" ? (
        <SettingsDropdown
          ariaLabel={label}
          disabled={busy}
          value={String(value ?? "")}
          placeholder="Select…"
          options={field.options.map((option) => ({
            value: option,
            label: option,
          }))}
          onChange={(next) => void save(next)}
        />
      ) : field.type === "secret" ? (
        <SettingsInput
          mono
          className="w-56"
          type="password"
          autoComplete="new-password"
          aria-label={label}
          aria-invalid={!!error}
          placeholder={saved ? "••••••••" : "Enter key"}
          value={draft ?? ""}
          disabled={busy}
          onChange={(e) => edit(e.target.value || null)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && draft) {
              e.preventDefault();
              void save(draft);
            } else if (e.key === "Escape" && draft !== null) {
              e.preventDefault();
              edit(null);
            }
          }}
          endActions={
            draft ? (
              <SettingsInputAction
                emphasis
                disabled={busy}
                onClick={() => void save(draft)}
              >
                Save
              </SettingsInputAction>
            ) : (
              saved && (
                <SettingsInputAction
                  iconOnly
                  aria-label="Clear secret"
                  title="Clear secret"
                  disabled={busy}
                  onClick={() => void save(null)}
                >
                  <XIcon />
                </SettingsInputAction>
              )
            )
          }
        />
      ) : (
        <SettingsInput
          mono={field.type === "number"}
          aria-label={label}
          aria-invalid={!!error}
          type={field.type === "number" ? "number" : "text"}
          min={field.type === "number" ? field.min : undefined}
          max={field.type === "number" ? field.max : undefined}
          step={field.type === "number" ? "any" : undefined}
          className="w-56"
          value={draft ?? String(value ?? "")}
          disabled={busy}
          onChange={(e) => edit(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing)
              e.currentTarget.blur();
          }}
        />
      )}
    </SettingsRow>
  );
}

export function CustomExtensionSettings({
  extension,
}: {
  extension: InstalledExtensionSummary & { manifest: ExtensionManifest };
}) {
  const { id, manifest, trusted, mcpEnabled, discoveredTools } = extension;
  const { name, version, roles, settings: fields, mcp } = manifest;
  const actions = useExtensionActions();
  const [settings, setSettings] = useState<ExtensionSettings>();
  const [error, setError] = useState("");
  const { refreshMcpTools, setMcpEnabled, setToolEnabled } =
    useCustomExtensionsStore.getState();
  const [refreshing, setRefreshing] = useState(false);
  const [toolError, setToolError] = useState("");
  const attempted = useRef<string | null>(null);
  const previousConfig = useRef(extension.configRevision);
  async function refreshTools() {
    setRefreshing(true);
    setToolError("");
    try {
      await refreshMcpTools(id);
    } catch (e) {
      setToolError(String(e));
    } finally {
      setRefreshing(false);
    }
  }
  function saveTool(change: Promise<void>) {
    setToolError("");
    void change.catch((e) => setToolError(String(e)));
  }
  useEffect(() => {
    const key = `${id}:${extension.installRevision}:${extension.configRevision}`;
    if (!trusted || !mcp || refreshing || attempted.current === key) return;
    const changed = previousConfig.current !== extension.configRevision;
    if (!changed && (discoveredTools.length || extension.lastError)) return;
    previousConfig.current = extension.configRevision;
    attempted.current = key;
    void refreshTools();
  }, [
    id,
    extension.installRevision,
    extension.configRevision,
    refreshing,
    trusted,
    mcp,
    discoveredTools.length,
    extension.lastError,
  ]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!fields.length) return;
    let live = true;
    void useCustomExtensionsStore
      .getState()
      .getSettings(id)
      .then(
        (next) => {
          if (live) {
            setSettings(next);
            setError("");
          }
        },
        (e) => {
          if (live) {
            setError(String(e));
          }
        },
      );
    return () => {
      live = false;
    };
  }, [id, extension, revision]);
  return (
    <section aria-label={`${name} settings`} className="wrap-anywhere">
      <div data-settings-row-id="extension-overview">
        <SettingsGroup
          title="Overview"
          titleAction={
            <div className="flex items-center gap-1">
              <SettingsAction
                disabled={actions.busy}
                onClick={() => actions.previewFolder(id)}
              >
                Update from folder
              </SettingsAction>
              <SettingsUtility
                className="hover:text-destructive"
                disabled={actions.busy}
                onClick={() => actions.remove(extension)}
              >
                Remove
              </SettingsUtility>
            </div>
          }
        >
          <SettingsRow title="Version" contentClassName="font-mono">
            {version}
          </SettingsRow>
          <SettingsRow title="Roles" contentClassName="font-sans">
            {roleLabel(roles)}
          </SettingsRow>
          <SettingsRow title="Status" contentClassName="font-sans">
            <SettingsStatus tone={trusted ? "good" : "warning"}>
              {trusted ? "Trusted" : "Needs review"}
            </SettingsStatus>
          </SettingsRow>
        </SettingsGroup>
      </div>
      {!!fields.length && (
        <SettingsGroup title="Settings">
          {error && (
            <SettingsNotice tone="error">
              <span role="alert">{error}</span>
            </SettingsNotice>
          )}
          {fields.map((field) =>
            settings ? (
              <SettingControl
                key={field.id}
                id={id}
                field={field}
                settings={settings}
                onSaved={(next) => {
                  setSettings((current) => {
                    if (!current) return current;
                    if (field.type === "secret") {
                      const keys = new Set(current.secretKeysSet);
                      if (next) keys.add(field.id);
                      else keys.delete(field.id);
                      return { ...current, secretKeysSet: [...keys] };
                    }
                    return {
                      ...current,
                      values: { ...current.values, [field.id]: next },
                    };
                  });
                  setRevision((v) => v + 1);
                }}
              />
            ) : (
              <SettingsRow
                key={field.id}
                id={`field-${field.id}`}
                title={field.label}
              >
                …
              </SettingsRow>
            ),
          )}
        </SettingsGroup>
      )}
      {mcp && (
        <AgentToolsGroup
          titleAction={
            <SettingsUtility
              disabled={refreshing || !trusted}
              onClick={refreshTools}
            >
              <RefreshCwIcon
                className={refreshing ? "animate-spin" : undefined}
              />{" "}
              Refresh tools
            </SettingsUtility>
          }
          headerRows={
            <>
              <SettingsRow
                title="Command"
                contentClassName="text-right text-xs"
              >
                <code className="min-w-0 font-mono">
                  {[mcp.command, ...mcp.args]
                    .map((arg) => JSON.stringify(arg))
                    .join(" ")}
                </code>
              </SettingsRow>
              {mcp.promptRule && (
                <SettingsRow
                  title="Agent guidance"
                  contentClassName="whitespace-pre-wrap text-right font-sans text-muted-foreground text-xs"
                >
                  {mcp.promptRule}
                </SettingsRow>
              )}
            </>
          }
          mcpEnabled={mcpEnabled}
          tools={discoveredTools}
          enabledTools={extension.enabledTools}
          disabled={!trusted}
          onToggleMcp={(next) => saveTool(setMcpEnabled(id, next))}
          onToggleTool={(toolName, next) =>
            saveTool(setToolEnabled(id, toolName, next))
          }
          footer={
            <>
              {(extension.lastError || toolError) && (
                <SettingsNotice tone="error" callout>
                  <span role="alert">{extension.lastError || toolError}</span>
                </SettingsNotice>
              )}
              {extension.lastStderr?.trim() && (
                <details className="py-2 text-muted-foreground text-xs">
                  <summary className="cursor-pointer">
                    Server diagnostics
                  </summary>
                  <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono">
                    {extension.lastStderr}
                  </pre>
                </details>
              )}
            </>
          }
        />
      )}
      {actions.dialog}
    </section>
  );
}
