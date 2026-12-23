import { useState } from "react";
import {
  ChevronDownIcon,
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
import {
  CORE_SIDEBAR_ORDER,
  CORE_SIDEBAR_SECTIONS,
} from "@/components/workspace/sidebar-layout";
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
  type ExtensionRole,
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
  mergeSidebarOrder,
  orderSidebarExtensions,
} from "@/lib/extensions/sidebar-sections";
import { useSettingsStore } from "@/stores/settings-store";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { useZoteroStore } from "@/stores/zotero-store";
import {
  SettingsGroup,
  SettingsRow,
  SettingsTabBar,
  PROJECT_ROLE_TABS,
} from "./settings-layout";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SettingsAction,
  SettingsEmptyState,
  SettingsIconAction,
  SettingsListItem,
  SettingsNotice,
  SettingsUtility,
} from "./settings-primitives";
import { SettingsSwitch } from "./settings-switch";
import { broadcastSettingsChanged } from "./solar-mode-effect";

export function roleLabel(roles: readonly ExtensionRole[]) {
  return roles
    .map((role) =>
      role === "welcome"
        ? "Welcome"
        : role === "author"
          ? "Author"
          : "Reviewer",
    )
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
      {preview.isUpdate && (
        <div className="wrap-anywhere space-y-1 empty:hidden">
          {preview.resetsAgentTools && (
            <p>
              Extension files or roles changed — agent tool toggles will reset
              after update.
            </p>
          )}
          {preview.retainedSecretKeys.length > 0 && (
            <p>Keeps saved secrets: {preview.retainedSecretKeys.join(", ")}</p>
          )}
          {preview.removedSecretKeys.length > 0 && (
            <p>
              Removes unused secrets: {preview.removedSecretKeys.join(", ")}
            </p>
          )}
        </div>
      )}
      {preview.baselineTampered && (
        <SettingsNotice tone="warning" callout>
          <span role="alert">
            Installed files were modified outside Catalex — showing all incoming
            files for full review.
          </span>
        </SettingsNotice>
      )}
      {mcp && (
        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-2">
          <p className="font-medium">
            Local MCP runs as your user account and can access your files and
            network.
          </p>
          {mcp.promptRule && (
            <p className="wrap-anywhere whitespace-pre-wrap">
              Agent guidance: {mcp.promptRule}
            </p>
          )}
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
              <SettingsNotice tone="error">
                <span role="alert" className="block max-h-16 overflow-y-auto">
                  {error}
                </span>
              </SettingsNotice>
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
                      await removeExtension(
                        removing.id,
                        removing.installRevision,
                      );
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
                          preview?.expectedPreviousRevision ?? null,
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

export function ExtensionsManage({
  onReenabled,
}: {
  onReenabled: (id: BuiltinExtensionId) => void;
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
  const [role, setRole] = useState<ProjectRole>("author");
  const [drag, setDrag] = useState<{ key: string; over?: string } | null>(null);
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
  function exportTemplate(template: StarterTemplateInfo["id"]) {
    void change(async () => {
      const destination = await open({
        directory: true,
        title: "Choose an empty folder for the starter extension",
      });
      if (!destination) return;
      await exportStarter(destination, template);
      toast.success("Starter exported");
    });
  }

  const sections: { key: string; title: string; Icon: LucideIcon }[] =
    customSidebarSections(extensions, role);
  if (role === "author" && enabled.zotero)
    sections.unshift({
      key: "zotero",
      title: ZOTERO_EXTENSION.name,
      Icon: ZOTERO_EXTENSION.icon,
    });
  const ordered = orderSidebarExtensions(sections, sidebarOrder[role]);
  const sortable = ordered.length > 1;
  const source = ordered.findIndex(({ key }) => key === drag?.key);
  function move(from: number, to: number) {
    if (pending || from < 0 || from === to || to < 0 || to >= ordered.length)
      return;
    const order = ordered.map(
      ({ key }) => parseCustomExtensionSectionId(key) ?? key,
    );
    order.splice(to, 0, ...order.splice(from, 1));
    const merged = mergeSidebarOrder(
      extensions,
      role,
      sidebarOrder[role],
      order,
    );
    void change(() => setSidebarOrder(role, merged));
  }

  return (
    <section aria-label="Manage extensions">
      <SettingsGroup title="Built-in">
        {BUILTIN_EXTENSIONS.map(
          ({ id, icon: Icon, name, description, roles }) => (
            <SettingsRow
              key={id}
              id={`manage-ext-${id}`}
              title={name}
              icon={<Icon className="size-4 shrink-0 text-muted-foreground" />}
              titleAction={
                <span className="text-muted-foreground text-xs">
                  {roleLabel(roles)}
                </span>
              }
              description={description}
              className="[&>div:first-child]:flex-1"
            >
              <SettingsSwitch
                label={
                  id === "zotero" ? "Enable Zotero extension" : "Spell Check"
                }
                checked={enabled[id]}
                disabled={pending || (id === "zotero" && loadingZotero)}
                onCheckedChange={(next) => toggleBuiltin(id, next)}
              />
            </SettingsRow>
          ),
        )}
        {zoteroError && (
          <SettingsNotice tone="error">
            <span role="alert">{zoteroError}</span>
          </SettingsNotice>
        )}
      </SettingsGroup>
      <SettingsGroup
        title="Installed"
        titleAction={
          <div className="flex flex-wrap justify-end gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SettingsUtility disabled={pending}>
                  Authoring kit <ChevronDownIcon />
                </SettingsUtility>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => exportTemplate("declarative")}
                >
                  Export Declarative starter…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => exportTemplate("mcp-node")}>
                  Export MCP (Node) starter…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => copyGuide("agentPrompt")}>
                  Copy agent prompt
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => copyGuide("agentsGuidePath")}>
                  Copy AGENTS.md path
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <SettingsAction
              data-settings-row-id="install-extension"
              disabled={actions.busy}
              onClick={() => actions.previewFolder()}
            >
              <FolderOpenIcon />
              Install from folder
            </SettingsAction>
          </div>
        }
      >
        {error ? (
          <SettingsNotice tone="error">
            <span role="alert" className="wrap-anywhere">
              {error}
            </span>
          </SettingsNotice>
        ) : (
          !extensions.length && (
            <SettingsEmptyState>
              {loaded ? "No custom extensions installed." : "Loading…"}
            </SettingsEmptyState>
          )
        )}
        {extensions.map((extension) => {
          const { id, manifest, enabled, trusted, status, error } = extension;
          const valid = trusted && status === "installed" && !!manifest;
          const name = manifest?.name ?? id;
          const Icon = resolveExtensionIcon(manifest?.icon);
          return (
            <SettingsRow
              key={id}
              id={`manage-ext-${id}`}
              title={name}
              icon={<Icon className="size-4 shrink-0 text-muted-foreground" />}
              titleAction={
                manifest && (
                  <span className="text-muted-foreground text-xs">
                    {[manifest.version, roleLabel(manifest.roles)]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                )
              }
              className="wrap-anywhere [&>div:first-child]:flex-1"
              description={
                error ?? manifest?.description ?? "Reinstall to enable."
              }
              message={
                !valid && (
                  <span className="text-destructive">
                    {status === "tampered" ? "Tampered" : "Error"}
                  </span>
                )
              }
              contentClassName="gap-1 font-sans"
            >
              <SettingsUtility
                disabled={actions.busy}
                aria-label={`Update ${name}`}
                onClick={() => actions.previewFolder(id)}
              >
                Update
              </SettingsUtility>
              <SettingsIconAction
                disabled={actions.busy}
                title={`Remove ${name}`}
                className="text-muted-foreground hover:text-destructive"
                onClick={() => actions.remove(extension)}
              >
                <Trash2Icon />
              </SettingsIconAction>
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
      <div data-settings-row-id="sidebar-order" className="mt-4 scroll-mt-4">
        <SettingsGroup
          title="Sidebar order"
          headerSlot={
            <SettingsTabBar
              id="sidebar-order"
              panelId="sidebar-order-panel"
              label="Sidebar role"
              value={role}
              options={PROJECT_ROLE_TABS}
              onChange={(next) => {
                setDrag(null);
                setRole(next);
              }}
            />
          }
        >
          <div
            id="sidebar-order-panel"
            role="tabpanel"
            aria-labelledby={`sidebar-order-tab-${role}`}
            className="text-sm"
          >
            <div className="pt-2.5 pb-1 font-medium text-[11px] text-muted-foreground/75">
              Workspace
            </div>
            <div className="divide-y divide-border/45">
              {CORE_SIDEBAR_ORDER[role].map((key) => {
                const { title, Icon } = CORE_SIDEBAR_SECTIONS[key];
                return (
                  <div key={key} data-sidebar-order-core={key}>
                    <SettingsListItem fixed title={title} icon={Icon} />
                  </div>
                );
              })}
            </div>
            <div className="border-border/60 border-t pt-2.5 pb-1 font-medium text-[11px] text-muted-foreground/75">
              Extensions
            </div>
            {!ordered.length ? (
              <SettingsEmptyState>
                No sidebar extensions enabled.
              </SettingsEmptyState>
            ) : (
              <div className="divide-y divide-border/45">
                {ordered.map(({ key, title, Icon }, index) => (
                  <SettingsListItem
                    key={key}
                    title={title}
                    icon={Icon}
                    reorderPosition="end"
                    reorder={
                      sortable
                        ? {
                            index,
                            disabled: pending,
                            active: source >= 0,
                            target: drag?.over === key && source !== index,
                            start: () => setDrag({ key }),
                            hover: () => {
                              if (drag && drag.over !== key)
                                setDrag({ ...drag, over: key });
                            },
                            leave: () => {
                              if (drag?.over === key)
                                setDrag({ key: drag.key });
                            },
                            end: () => setDrag(null),
                            drop: () => {
                              setDrag(null);
                              move(source, index);
                            },
                            move: (to) => move(index, to),
                          }
                        : undefined
                    }
                  />
                ))}
              </div>
            )}
          </div>
        </SettingsGroup>
      </div>
      {actions.dialog}
    </section>
  );
}
