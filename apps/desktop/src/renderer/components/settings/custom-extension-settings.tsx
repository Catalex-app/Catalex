import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  ExtensionManifest,
  ExtensionSettings,
  InstalledExtensionSummary,
  SettingFieldDef,
} from "@/lib/extensions/custom-types";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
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
  onSaved: () => void;
}) {
  const { id: key, label } = field;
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
    setBusy(true);
    setError("");
    try {
      if (field.type === "secret") {
        if (next === null) await clearSecret(id, key);
        else await setSecret(id, key, String(next));
      } else await updateSettings(id, { [key]: next });
      setDraft(null);
      onSaved();
    } catch (e) {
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
  function edit(text: string) {
    setDraft(text);
    setError("");
  }
  return (
    <SettingsRow
      id={`field-${key}`}
      title={label}
      contentClassName={
        field.type === "number"
          ? "flex-col items-end gap-1"
          : "flex-col items-end gap-1 font-sans"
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
        <div className="flex w-full max-w-xs items-center gap-1 font-sans">
          {saved && (
            <span className="text-muted-foreground text-xs">Saved</span>
          )}
          <Input
            className="h-8 min-w-0 rounded-lg text-xs"
            type="password"
            autoComplete="new-password"
            aria-label={label}
            value={draft ?? ""}
            disabled={busy}
            onChange={(e) => edit(e.target.value)}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !draft}
            onClick={() => void save(draft)}
          >
            Save
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || !saved}
            onClick={() => void save(null)}
          >
            Clear
          </Button>
        </div>
      ) : (
        <Input
          aria-label={label}
          aria-invalid={!!error}
          type={field.type === "number" ? "number" : "text"}
          min={field.type === "number" ? field.min : undefined}
          max={field.type === "number" ? field.max : undefined}
          step={field.type === "number" ? "any" : undefined}
          className="h-8 max-w-56 rounded-lg text-xs"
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
      {error && (
        <p
          role="alert"
          className="wrap-anywhere font-sans text-destructive text-xs"
        >
          {error}
        </p>
      )}
      {field.description && (
        <p className="wrap-anywhere text-right font-sans text-muted-foreground text-xs">
          {field.description}
        </p>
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
            setSettings(undefined);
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
              <Button
                variant="outline"
                size="xs"
                disabled={actions.busy}
                onClick={() => actions.previewFolder(id)}
              >
                Update from folder
              </Button>
              <Button
                variant="ghost"
                size="xs"
                className="text-destructive"
                disabled={actions.busy}
                onClick={() => actions.remove(extension)}
              >
                Remove
              </Button>
            </div>
          }
        >
          <SettingsRow title="Version">{version}</SettingsRow>
          <SettingsRow title="Roles" contentClassName="font-sans">
            {roleLabel(roles)}
          </SettingsRow>
          <SettingsRow title="Status" contentClassName="font-sans">
            {trusted ? "Trusted" : "Needs review"}
          </SettingsRow>
        </SettingsGroup>
      </div>
      {!!fields.length && (
        <div className="[&_[data-settings-row-id]>div:first-child>div]:max-w-40 [&_[data-settings-row-id]>div:first-child>div]:whitespace-normal">
          <SettingsGroup title="Settings">
            {error ? (
              <p role="alert" className="py-2 text-destructive text-xs">
                {error}
              </p>
            ) : (
              fields.map((field) =>
                settings ? (
                  <SettingControl
                    key={field.id}
                    id={id}
                    field={field}
                    settings={settings}
                    onSaved={() => setRevision((v) => v + 1)}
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
              )
            )}
          </SettingsGroup>
        </div>
      )}
      {mcp && (
        <SettingsGroup title="Agent Tools (MCP)">
          <SettingsRow title="Command" contentClassName="text-right text-xs">
            <code>
              {[mcp.command, ...mcp.args]
                .map((arg) => JSON.stringify(arg))
                .join(" ")}
            </code>
          </SettingsRow>
          <SettingsRow title="Status" contentClassName="font-sans text-sm">
            {mcpEnabled ? "On" : "Off"} · {discoveredTools.length} tools
            discovered
          </SettingsRow>
        </SettingsGroup>
      )}
      {actions.dialog}
    </section>
  );
}
