import { useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  FolderOpenIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  type BuiltinExtensionId,
  parseCustomExtensionSectionId,
} from "../../../builtin-extensions";
import type { ProjectRole } from "../../../project-role";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { open } from "@/lib/desktop/dialog";
import {
  type StarterTemplateInfo,
  type DraftPreview,
  type InstalledExtensionSummary,
  resolveExtensionIcon,
} from "@/lib/extensions/custom-types";
import {
  BUILTIN_EXTENSIONS,
  useEnabledExtensions,
  ZOTERO_EXTENSION,
} from "@/lib/extensions/registry";
import {
  customSidebarSections,
  orderSidebarExtensions,
} from "@/lib/extensions/sidebar-sections";
import { useSettingsStore } from "@/stores/settings-store";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { useZoteroStore } from "@/stores/zotero-store";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import { SettingsDropdown } from "./settings-dropdown";
import { SettingsSwitch } from "./settings-switch";
import { broadcastSettingsChanged } from "./solar-mode-effect";

export function roleLabel(roles: readonly ProjectRole[]) {
  return roles
    .map((role) => (role === "author" ? "Author" : "Reviewer"))
    .join(" · ");
}
const badge =
  "rounded-md bg-background/80 px-1.5 py-0.5 text-muted-foreground text-[11px] ring-1 ring-border/60 dark:bg-muted/80 dark:ring-border/50";
function ReviewDetails({ preview }: { preview: DraftPreview }) {
  const { manifest, diff, capabilities } = preview;
  if (!preview.valid || !manifest)
    return (
      <ul className="space-y-2 text-sm">
        {preview.diagnostics.map(({ field, message }, index) => (
          <li key={index}>
            <strong>{field}</strong> · {message}
          </li>
        ))}
      </ul>
    );
  const { mcp, roles } = manifest;
  return (
    <div className="space-y-3 text-xs">
      <div>
        <div className="font-medium text-sm">
          {manifest.name}{" "}
          <span className="font-mono text-muted-foreground text-xs">
            {manifest.version}
          </span>
        </div>
        <div className="text-muted-foreground">
          {manifest.id} · {roleLabel(roles)}
        </div>
        <p className="mt-1">{manifest.description}</p>
      </div>
      <div className="flex flex-wrap gap-1">
        {capabilities
          .filter(
            (text) =>
              !text.startsWith("MCP runs local code") &&
              text !== "Available in Reviewer projects.",
          )
          .map((text) => (
            <span key={text} className={badge}>
              {text}
            </span>
          ))}
        {roles.includes("reviewer") && (
          <span className="rounded-md border border-foreground/30 px-1.5 py-0.5 font-medium text-[11px]">
            Reviewer access
          </span>
        )}
      </div>
      {mcp && (
        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-2">
          <p className="font-medium">
            Local MCP runs as your user account and can access your files and
            network.
          </p>
          <pre className="whitespace-pre-wrap font-mono text-[11px]">
            {JSON.stringify(
              { command: mcp.command, args: mcp.args, env: mcp.env },
              null,
              2,
            )}
          </pre>
        </div>
      )}
      <div>
        <div className="pb-1 font-medium">
          Files · {diff.added} added · {diff.modified} modified · {diff.removed}{" "}
          removed · {diff.unchanged} unchanged
        </div>
        {diff.files.map((file) => (
          <details key={file.path} className="border-border/60 border-t py-1.5">
            <summary className="cursor-pointer">
              <span className="font-mono">{file.path}</span>{" "}
              <span className="text-muted-foreground">
                · {file.change} · {file.oldBytes} → {file.newBytes} B
              </span>
            </summary>
            <pre className="app-scrollbar mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-border/50 bg-background/80 p-2 font-mono text-[11px]">
              {file.unifiedDiff ?? "Text diff unavailable."}
            </pre>
          </details>
        ))}
        {diff.truncated && <p>File list truncated.</p>}
      </div>
    </div>
  );
}

type Review = { draftDir: string; preview: DraftPreview; expectedId?: string };

export function useExtensionActions() {
  const [review, setReview] = useState<Review | null>(null);
  const [removing, setRemoving] = useState<InstalledExtensionSummary | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { previewDraft, installFromDraft, removeExtension } =
    useCustomExtensionsStore.getState();
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      if (review || removing) setError(String(e));
      else toast.error(String(e));
    } finally {
      setBusy(false);
    }
  }
  function previewFolder(expectedId?: string, path?: string) {
    void run(async () => {
      const draftDir =
        path ??
        (await open({
          directory: true,
          multiple: false,
          title: "Select extension folder",
        }));
      if (!draftDir) return;
      const preview = await previewDraft(draftDir);
      if (expectedId && preview.valid && preview.manifest?.id !== expectedId) {
        setReview({
          draftDir,
          expectedId,
          preview: {
            ...preview,
            valid: false,
            diagnostics: [
              {
                field: "id",
                severity: "error",
                message: `Choose the folder for ${expectedId}.`,
              },
            ],
          },
        });
      } else setReview({ draftDir, preview, expectedId });
    });
  }
  function close() {
    setReview(null);
    setRemoving(null);
    setError("");
  }
  const preview = review?.preview;
  const verb = preview?.isUpdate ? "Update" : "Install";
  const confirm = preview?.manifest?.mcp ? `${verb} & Trust` : verb;
  const digest = preview?.valid && preview.manifest ? preview.digest : null;
  return {
    busy,
    previewFolder,
    remove: setRemoving,
    dialog: (review || removing) && (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next && !busy) close();
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] [overflow-wrap:anywhere] sm:max-w-[min(560px,calc(100vw-2rem))]">
          <DialogTitle>
            {removing
              ? "Remove extension?"
              : digest
                ? `Review & ${verb}`
                : "Invalid extension"}
          </DialogTitle>
          <div className="app-scrollbar min-h-0 overflow-y-auto">
            {removing ? (
              <DialogDescription>
                Remove {removing.manifest?.name ?? removing.id} and delete its
                settings and saved secrets?
              </DialogDescription>
            ) : (
              <>
                <DialogDescription className="sr-only">
                  Review the selected extension folder.
                </DialogDescription>
                {preview && <ReviewDetails preview={preview} />}
              </>
            )}
          </div>
          <div className="space-y-2">
            {error && (
              <p
                role="alert"
                className="max-h-16 overflow-y-auto text-destructive text-xs"
              >
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={close}
              >
                {digest || removing ? "Cancel" : "Close"}
              </Button>
              {removing && (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await removeExtension(removing.id);
                      close();
                    })
                  }
                >
                  Remove
                </Button>
              )}
              {review &&
                digest &&
                (error ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      previewFolder(review.expectedId, review.draftDir)
                    }
                  >
                    Preview again
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await installFromDraft(
                          review.draftDir,
                          digest,
                          Boolean(preview?.manifest?.mcp),
                        );
                        close();
                      })
                    }
                  >
                    {confirm}
                  </Button>
                ))}
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    ),
  };
}

function extensionLabel(
  Icon: LucideIcon,
  name: string,
  description: string,
  roles: readonly ProjectRole[],
  version?: string,
  problem?: string,
) {
  return (
    <div className="flex min-w-0 gap-2">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="font-medium">{name}</span>
          {version && (
            <span className="font-mono text-muted-foreground text-xs">
              {version}
            </span>
          )}
          {problem ? (
            <span className="rounded-md bg-destructive/10 px-1.5 text-destructive text-xs">
              {problem}
            </span>
          ) : (
            <span className={badge}>{roleLabel(roles)}</span>
          )}
        </div>
        <p className="text-muted-foreground text-xs">{description}</p>
      </div>
    </div>
  );
}

export function ExtensionsManage({
  onReenabled,
  onConfigure,
}: {
  onReenabled: (id: BuiltinExtensionId) => void;
  onConfigure: (id: BuiltinExtensionId) => void;
}) {
  const enabled = useEnabledExtensions();
  const zoteroError = useZoteroStore((s) => s.error);
  const loadingZotero = useZoteroStore((s) => !s.status && s.isLoadingStatus);
  const {
    extensions,
    sidebarOrder,
    setEnabled,
    setSidebarOrder,
    getAuthoringInfo,
    exportStarter,
    error,
    loaded,
  } = useCustomExtensionsStore();
  const actions = useExtensionActions();
  const [template, setTemplate] =
    useState<StarterTemplateInfo["id"]>("declarative");
  const [pending, setPending] = useState(false);
  async function change(action: () => Promise<void>) {
    setPending(true);
    try {
      await action();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setPending(false);
    }
  }
  function copyGuide(field: "agentsGuidePath" | "agentPrompt") {
    void change(async () => {
      const info = await getAuthoringInfo();
      await navigator.clipboard.writeText(info[field]);
      toast.success("Copied");
    });
  }
  function toggleBuiltin(id: BuiltinExtensionId, next: boolean) {
    if (id === "spelling") {
      useSettingsStore.getState().setSpellCheck(next);
      broadcastSettingsChanged();
    } else
      void change(async () => {
        const updated = await useZoteroStore
          .getState()
          .updateConnectorSettings({ extensionEnabled: next });
        if (next && updated?.extensionEnabled) onReenabled(id);
      });
  }
  return (
    <section
      aria-label="Manage extensions"
      className="[&_[data-settings-row-id^=manage-ext-]]:sm:grid-cols-[minmax(0,1fr)_auto]"
    >
      <SettingsGroup title="Built-in Extensions">
        {BUILTIN_EXTENSIONS.map(({ id, icon, name, description, roles }) => (
          <SettingsRow
            key={id}
            id={`manage-ext-${id}`}
            title=""
            titleAction={extensionLabel(icon, name, description, roles)}
            contentClassName="gap-1 font-sans"
          >
            {enabled[id] && (
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Configure ${name}`}
                onClick={() => onConfigure(id)}
              >
                Configure
              </Button>
            )}
            <SettingsSwitch
              label={
                id === "zotero" ? "Enable Zotero extension" : "Spell Check"
              }
              checked={enabled[id]}
              disabled={pending || (id === "zotero" && loadingZotero)}
              onCheckedChange={(next) => toggleBuiltin(id, next)}
            />
          </SettingsRow>
        ))}
        {zoteroError && (
          <p role="alert" className="text-destructive text-xs">
            {zoteroError}
          </p>
        )}
      </SettingsGroup>
      <SettingsGroup
        title="Custom Extensions"
        titleAction={
          <Button
            size="xs"
            variant="outline"
            data-settings-row-id="install-extension"
            disabled={actions.busy}
            onClick={() => actions.previewFolder()}
          >
            <FolderOpenIcon />
            Install from folder
          </Button>
        }
      >
        {error ? (
          <p
            role="alert"
            className="wrap-anywhere py-2 text-destructive text-xs"
          >
            {error}
          </p>
        ) : (
          !extensions.length && (
            <p className="py-3 text-muted-foreground text-xs">
              {loaded ? "No custom extensions installed." : "Loading…"}
            </p>
          )
        )}
        {extensions.map((extension) => {
          const { id, manifest, enabled, trusted, status, error } = extension;
          const valid = trusted && status === "installed" && !!manifest;
          const name = manifest?.name ?? id;
          return (
            <SettingsRow
              key={id}
              id={`manage-ext-${id}`}
              title=""
              titleAction={extensionLabel(
                resolveExtensionIcon(manifest?.icon),
                name,
                error ?? manifest?.description ?? "Reinstall to enable.",
                manifest?.roles ?? [],
                manifest?.version,
                valid
                  ? undefined
                  : status === "tampered"
                    ? "Tampered"
                    : "Error",
              )}
              contentClassName="gap-1 font-sans"
            >
              <Button
                size="xs"
                variant="ghost"
                disabled={actions.busy}
                aria-label={`Update ${name}`}
                onClick={() => actions.previewFolder(id)}
              >
                Update
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={actions.busy}
                aria-label={`Remove ${name}`}
                className="text-muted-foreground hover:text-destructive"
                onClick={() => actions.remove(extension)}
              >
                <Trash2Icon />
              </Button>
              <SettingsSwitch
                label={`Enable ${name}`}
                checked={valid && enabled}
                disabled={!valid || pending}
                onCheckedChange={(next) =>
                  void change(() => setEnabled(id, next))
                }
              />
            </SettingsRow>
          );
        })}
      </SettingsGroup>
      <div data-settings-row-id="sidebar-order">
        <SettingsGroup title="Sidebar Order">
          <p className="pt-2 text-muted-foreground text-xs">
            Core sections (Files, Outline, System Prompts) stay fixed.
          </p>
          {(["author", "reviewer"] as const).map((role) => {
            const sections: { key: string; title: string; Icon: LucideIcon }[] =
              customSidebarSections(extensions, role);
            if (role === "author" && enabled.zotero)
              sections.unshift({
                key: "zotero",
                title: ZOTERO_EXTENSION.name,
                Icon: ZOTERO_EXTENSION.icon,
              });
            const ordered = orderSidebarExtensions(
              sections,
              sidebarOrder[role],
            );
            if (!ordered.length && role === "reviewer") return null;
            function move(index: number, offset: number) {
              const order = ordered.map(
                ({ key }) => parseCustomExtensionSectionId(key) ?? key,
              );
              const target = index + offset;
              [order[index], order[target]] = [order[target], order[index]];
              void change(() => setSidebarOrder(role, order));
            }
            const label = roleLabel([role]);
            return (
              <div key={role} role="group" aria-label={label}>
                <h3 className="pt-3 font-medium text-muted-foreground text-xs">
                  {label}
                </h3>
                {!ordered.length && (
                  <p className="py-2 text-muted-foreground text-xs">
                    No sidebar extensions enabled.
                  </p>
                )}
                {ordered.map(({ key, title, Icon }, index) => (
                  <SettingsRow
                    key={key}
                    title=""
                    titleAction={
                      <div className="flex min-w-0 items-center gap-2">
                        <Icon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="max-w-[45vw] truncate font-sans text-sm">
                          {title}
                        </span>
                      </div>
                    }
                    contentClassName="gap-1 font-sans"
                  >
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Move ${title} up`}
                      disabled={pending || index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Move ${title} down`}
                      disabled={pending || index === ordered.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDownIcon />
                    </Button>
                  </SettingsRow>
                ))}
              </div>
            );
          })}
        </SettingsGroup>
      </div>
      <SettingsGroup title="Authoring Kit">
        <SettingsRow
          title="Starter template"
          contentClassName="flex-wrap gap-1 font-sans"
        >
          <SettingsDropdown<StarterTemplateInfo["id"]>
            ariaLabel="Starter template"
            value={template}
            onChange={setTemplate}
            disabled={pending}
            options={[
              {
                value: "declarative",
                label: "Declarative",
                labelClassName: "font-sans",
              },
              {
                value: "mcp-node",
                label: "MCP (Node)",
                labelClassName: "font-sans",
              },
            ]}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={() =>
              void change(async () => {
                const destination = await open({
                  directory: true,
                  title: "Choose an empty folder for the starter extension",
                });
                if (!destination) return;
                await exportStarter(destination, template);
                toast.success("Starter exported");
              })
            }
          >
            <FolderOpenIcon /> Export starter
          </Button>
        </SettingsRow>
        <SettingsRow
          title="Agent prompt"
          contentClassName="flex-wrap gap-1 font-sans"
        >
          <Button
            size="xs"
            variant="ghost"
            disabled={pending}
            onClick={() => copyGuide("agentsGuidePath")}
          >
            Copy AGENTS.md path
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={() => copyGuide("agentPrompt")}
          >
            Copy prompt
          </Button>
        </SettingsRow>
      </SettingsGroup>
      {actions.dialog}
    </section>
  );
}
