import { useStore } from "zustand";
import { PROVIDER_SETUP_STORES } from "@/stores/provider-stores";
import { openRecentProject } from "@/hooks/use-project-actions";
import {
  Hint,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toast } from "sonner";
import { invoke } from "@/lib/desktop/core";
import { useMissingProjectFolders } from "@/hooks/use-missing-project-folders";
import { useProjectOwnership } from "@/hooks/use-project-ownership";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isDesktop } from "@/lib/desktop/bridge";
import { getCurrentWebview } from "@/lib/desktop/webview";
import { stat } from "@/lib/desktop/fs";
import { LatexInstallationControl } from "./latex-installation";
import {
  ArrowUpIcon,
  ArrowDownIcon,
  PlusIcon,
  XIcon,
  Settings2Icon,
  Trash2Icon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  CopyIcon,
  RefreshCwIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { type ChatProvider, useSettingsStore } from "@/stores/settings-store";
import { HARNESSES, PROVIDER_ORDER } from "@/lib/agent-harness";
import { useProjectStore } from "@/stores/project-store";
import { useNewProjectDialogStore } from "@/stores/new-project-dialog-store";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import {
  cliVersion,
  copyUpdateCommand,
  useAvailableCliUpdate,
  useCliUpdatesStore,
} from "@/stores/cli-updates-store";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ProviderIcon } from "@/components/ui/provider-icon";
import { ProjectConfigureDialog } from "./project-configure-dialog";
import { ProjectTrashDialog } from "./project-trash-dialog";
import { ClaudeSetup } from "./claude-setup";
import { CodexSetup } from "./codex-setup";
import {
  CollapsibleSectionBody,
  HANDWRITTEN_CAT_FONT,
  Sidebar,
} from "./workspace/sidebar";
import { cn } from "@/lib/utils";
import { getElementFromNativeDropPosition } from "@/lib/desktop/native-drop";
import { detectTexlive, type TexliveStatus } from "@/lib/latex-compiler";
import { projectKey, projectRole, type ProjectRole } from "../../project-role";

function formatRecentProjectTimestamp(lastOpened: number) {
  const date = new Date(lastOpened);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function EmptyRecentProjects() {
  return (
    <div
      className="relative h-full min-h-[260px] overflow-hidden"
      data-testid="welcome-empty-projects"
    >
      <div className="absolute top-[94px] left-[14px] h-[42px] w-[280px] origin-left rotate-[2deg]">
        <svg
          viewBox="0 0 60 36"
          className="h-[34px] w-[52px] overflow-visible text-foreground/75"
          fill="none"
          aria-hidden="true"
          data-testid="welcome-empty-project-arrow"
        >
          <g
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M2 11.5C14 10.8 24 13.2 28 17.6C32 22.4 29.4 29.3 24 30C19.1 30.7 16.4 27.3 17.6 23.4C18.8 19.4 23.9 17.8 29 18.7C38.5 20.4 46 24.1 53 28.8"
              pathLength="1"
              className="welcome-empty-arrow-stroke"
              data-testid="welcome-empty-project-arrow-stroke"
            />
            <path
              d="M2 11.5L10.5 4.6"
              pathLength="1"
              className="welcome-empty-arrow-head welcome-empty-arrow-head-upper"
              data-testid="welcome-empty-project-arrow-head-upper"
            />
            <path
              d="M2 11.5L9.7 17.4"
              pathLength="1"
              className="welcome-empty-arrow-head welcome-empty-arrow-head-lower"
              data-testid="welcome-empty-project-arrow-head-lower"
            />
          </g>
        </svg>
        <p
          className="absolute top-5 left-[57px] whitespace-nowrap font-semibold text-foreground/75 text-sm leading-snug"
          style={{ fontFamily: HANDWRITTEN_CAT_FONT }}
          data-testid="welcome-empty-project-note"
        >
          <span
            className="welcome-empty-note-line welcome-empty-note-line-first"
            data-testid="welcome-empty-project-note-line-first"
          >
            Start a new project
          </span>
          <span
            className="welcome-empty-note-line welcome-empty-note-line-second"
            data-testid="welcome-empty-project-note-line-second"
          >
            from here
          </span>
        </p>
      </div>
    </div>
  );
}

// Retain the last setup guidance through checking and the collapse animation.
function useSetupGuidance<T extends string>(status: T) {
  const [lastUnavailable, setLastUnavailable] = useState<T | undefined>(
    undefined,
  );
  useEffect(() => {
    if (status !== "checking" && status !== "ready" && status !== "disabled")
      setLastUnavailable(status);
  }, [status]);
  return {
    status: lastUnavailable,
    expanded:
      status !== "ready" &&
      status !== "disabled" &&
      lastUnavailable !== undefined,
  };
}

export function ProjectPicker() {
  const [trashProject, setTrashProject] = useState<{
    name: string;
    path: string;
  } | null>(null);
  const [configureProject, setConfigureProject] = useState<{
    name: string;
    path: string;
    role?: ProjectRole;
    occupied?: boolean;
    missing?: boolean;
  } | null>(null);
  const newProjectOpen = useNewProjectDialogStore((s) => s.open);
  const showNewProject = useNewProjectDialogStore((s) => s.show);

  useLayoutEffect(() => {
    const html = document.documentElement;
    html.setAttribute("data-welcome-screen", "");
    return () => html.removeAttribute("data-welcome-screen");
  }, []);

  const projectOwners = useProjectOwnership();
  const missingFolders = useMissingProjectFolders();
  const recentProjects = useProjectStore((s) => s.recentProjects);
  const [projectSort, setProjectSort] = useState<{
    column: "name" | "lastOpened";
    direction: "ascending" | "descending";
  }>({ column: "lastOpened", direction: "descending" });
  const sortedProjects = [...recentProjects].sort((a, b) => {
    const comparison =
      projectSort.column === "name"
        ? a.name.localeCompare(b.name, undefined, {
            numeric: true,
            sensitivity: "base",
          })
        : a.lastOpened - b.lastOpened;
    return (
      (comparison || a.path.localeCompare(b.path)) *
      (projectSort.direction === "ascending" ? 1 : -1)
    );
  });
  const toggleProjectSort = (column: "name" | "lastOpened") => {
    setProjectSort((current) => ({
      column,
      direction:
        current.column === column
          ? current.direction === "ascending"
            ? "descending"
            : "ascending"
          : column === "name"
            ? "ascending"
            : "descending",
    }));
  };
  const removeRecentProject = useProjectStore((s) => s.removeRecentProject);
  const dropAreaRef = useRef<HTMLDivElement>(null);
  const sidebarDropRef = useRef<HTMLDivElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  useEffect(() => {
    setIsDragOver(false);
    if (!isDesktop()) return;
    // The popup handles drops while it is open.
    if (newProjectOpen) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent(async ({ payload }) => {
        if (cancelled) return;
        if (payload.type === "leave") {
          setIsDragOver(false);
          return;
        }
        const inside = [dropAreaRef.current, sidebarDropRef.current].some(
          (area) => {
            const target = getElementFromNativeDropPosition(payload.position, {
              root: area,
            });
            return Boolean(area && target && area.contains(target));
          },
        );
        setIsDragOver(payload.type !== "drop" && inside);
        if (payload.type !== "drop" || !inside) return;
        const paths = [...new Set(payload.paths)];
        const results = await Promise.allSettled(
          paths.map(async (path) => (await stat(path)).isDirectory),
        );
        if (cancelled) return;
        const folder = paths.find((_, index) => {
          const result = results[index];
          return result.status === "fulfilled" && result.value;
        });
        // The popup collects the display name and role for the dropped folder.
        if (folder) showNewProject("folder", folder);
      })
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch((error) =>
        console.warn("Project folder drop unavailable:", error),
      );
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [newProjectOpen, showNewProject]);

  const enabledProviders = useSettingsStore((s) => s.enabledProviders);
  const claudeStatus = useStore(PROVIDER_SETUP_STORES.claude, (s) => s.status);
  const codexStatus = useStore(PROVIDER_SETUP_STORES.codex, (s) => s.status);
  const claudeGuidance = useSetupGuidance(claudeStatus);
  const codexGuidance = useSetupGuidance(codexStatus);

  const [texliveStatus, setTexliveStatus] = useState<TexliveStatus | null>(
    null,
  );
  const savedLatexInstallation = useSettingsStore((s) => s.latexInstallation);
  const setLatexInstallation = useSettingsStore((s) => s.setLatexInstallation);
  const installations = texliveStatus?.installations;
  const selectedLatex = installations?.find(
    (i) => i.id === savedLatexInstallation,
  );
  const effectiveLatex = selectedLatex
    ? {
        ...texliveStatus,
        ...selectedLatex,
        latexmkAvailable: Boolean(selectedLatex.binaryPaths.latexmk),
      }
    : savedLatexInstallation && texliveStatus
      ? {
          ...texliveStatus,
          available: false,
          latexmkAvailable: false,
          engines: [],
          version: null,
        }
      : texliveStatus;
  useEffect(() => {
    if (!savedLatexInstallation && installations?.length) {
      setLatexInstallation(
        (installations.find((i) => i.available) ?? installations[0]).id,
      );
    }
  }, [savedLatexInstallation, installations, setLatexInstallation]);
  const [texliveCheckFailed, setTexliveCheckFailed] = useState(false);
  const [environmentChecking, setEnvironmentChecking] = useState(true);
  const environmentCheckInFlight = useRef(false);
  const refreshEnvironment = useCallback(async (force = false) => {
    if (environmentCheckInFlight.current) return;
    environmentCheckInFlight.current = true;
    setEnvironmentChecking(true);
    setTexliveCheckFailed(false);
    const enabled = useSettingsStore.getState().enabledProviders;
    try {
      await Promise.allSettled([
        ...PROVIDER_ORDER.flatMap((provider) =>
          enabled[provider] ? [refreshProvider(provider, force)] : [],
        ),
        detectTexlive()
          .then(setTexliveStatus)
          .catch(() => {
            setTexliveStatus(null);
            setTexliveCheckFailed(true);
          }),
      ]);
    } finally {
      environmentCheckInFlight.current = false;
      setEnvironmentChecking(false);
    }
    void useCliUpdatesStore.getState().checkUpdates({ force });
  }, []);
  const [latexGuidance, setLatexGuidance] = useState<TexliveStatus | null>(
    null,
  );
  useEffect(() => {
    if (
      !environmentChecking &&
      !texliveCheckFailed &&
      effectiveLatex &&
      !effectiveLatex.available
    ) {
      setLatexGuidance(effectiveLatex);
    }
  }, [
    environmentChecking,
    texliveCheckFailed,
    texliveStatus,
    savedLatexInstallation,
  ]);
  const showLatexGuidance = Boolean(
    latexGuidance &&
      (environmentChecking || texliveCheckFailed || !effectiveLatex?.available),
  );
  const anyProviderChecking = useSyncExternalStore(
    subscribeProviderEnvironment,
    isAnyEnabledProviderChecking,
  );
  const environmentBusy = environmentChecking || anyProviderChecking;

  useEffect(() => {
    void refreshEnvironment();
  }, [refreshEnvironment]);

  useEffect(() => {
    useAgentChatStore.getState().applyAgentDefaults();
  }, []);

  const handleOpenRecent = openRecentProject;

  return (
    <div className="flex h-full pt-0 pr-2 pl-3" data-testid="welcome-layout">
      <aside
        className="h-full w-60 shrink-0"
        data-welcome-sidebar
        data-testid="welcome-sidebar-panel"
      >
        <Sidebar
          wizardOnly
          wizardPanelTitle="Environment"
          wizardPanelActions={
            <Hint content="Check again">
              <Button
                variant="ghost"
                size="icon"
                className="size-6"
                aria-label="Check again"
                aria-busy={environmentBusy}
                disabled={environmentBusy}
                onClick={() => void refreshEnvironment(true)}
              >
                <RefreshCwIcon
                  className={cn("size-3.5", environmentBusy && "animate-spin")}
                />
              </Button>
            </Hint>
          }
          wizardPrimaryAction={
            <div
              ref={sidebarDropRef}
              className="w-full"
              data-testid="welcome-sidebar-drop-area"
            >
              <Button
                size="sm"
                className="w-full gap-2 font-semibold text-xs"
                data-testid="welcome-new-project-trigger"
                onClick={() => showNewProject()}
              >
                <PlusIcon className="size-4 shrink-0" />
                <span className="truncate">New Project</span>
              </Button>
            </div>
          }
          wizardPanel={
            <>
              <EnvironmentStatus
                texliveStatus={effectiveLatex}
                installationName={selectedLatex?.name}
                savedInstallationMissing={Boolean(
                  savedLatexInstallation && texliveStatus && !selectedLatex,
                )}
                texliveCheckFailed={texliveCheckFailed}
                texliveChecking={environmentChecking}
              />
              <CollapsibleSectionBody expanded={showLatexGuidance}>
                <div className="pt-3">
                  <LatexInstallationControl
                    status={latexGuidance}
                    recommendationOnly
                    actions={
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={environmentBusy}
                        onClick={() => void refreshEnvironment(true)}
                      >
                        <RefreshCwIcon
                          className={cn(
                            "size-4",
                            environmentBusy && "animate-spin",
                          )}
                        />
                        {environmentBusy ? "Checking…" : "Recheck"}
                      </Button>
                    }
                  />
                </div>
              </CollapsibleSectionBody>
              <CollapsibleSectionBody
                expanded={enabledProviders.claude && claudeGuidance.expanded}
              >
                <div className="pt-2" inert={environmentBusy}>
                  {enabledProviders.claude && claudeGuidance.status && (
                    <ClaudeSetup statusOverride={claudeGuidance.status} />
                  )}
                </div>
              </CollapsibleSectionBody>
              <CollapsibleSectionBody
                expanded={enabledProviders.codex && codexGuidance.expanded}
              >
                <div className="pt-2" inert={environmentBusy}>
                  {enabledProviders.codex && codexGuidance.status && (
                    <CodexSetup
                      checkOnMount={false}
                      statusOverride={codexGuidance.status}
                    />
                  )}
                </div>
              </CollapsibleSectionBody>
            </>
          }
        />
      </aside>

      <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col pb-2 pl-3">
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex h-10 shrink-0 items-center gap-2 overflow-hidden px-2">
            <div
              data-welcome-header-drag-region="true"
              data-window-drag-region
              className="min-w-0 flex-1 truncate font-semibold text-foreground text-sm"
            >
              <span className="pointer-events-none">Projects</span>
            </div>
          </div>

          <div className="mt-0 min-h-0 flex-1">
            <div
              ref={dropAreaRef}
              data-testid="welcome-project-drop-area"
              className={cn(
                "relative flex h-full min-h-0 flex-col overflow-hidden rounded-panel border transition-colors",
                isDragOver
                  ? "border-orange-400 bg-orange-400/10"
                  : "border-border/70 bg-muted/25",
              )}
            >
              <div className="app-scrollbar min-h-0 flex-1 overflow-auto">
                {recentProjects.length === 0 ? (
                  <EmptyRecentProjects />
                ) : (
                  <table className="grid w-full grid-cols-[max-content_minmax(0,1fr)_min(calc(30%_-_1.95rem),18rem)_max-content] gap-y-1 px-3 text-sm">
                    <thead className="sticky top-0 z-10 col-span-4 grid grid-cols-subgrid bg-transparent">
                      <tr className="col-span-4 grid grid-cols-subgrid text-muted-foreground">
                        {(
                          [
                            ["role", "Role"],
                            ["name", "Title"],
                            ["lastOpened", "Last Modified"],
                          ] as const
                        ).map(([column, label]) =>
                          column === "role" ? (
                            <th
                              key={column}
                              scope="col"
                              className="px-5 py-3 text-left font-medium"
                            >
                              Role
                            </th>
                          ) : (
                            <th
                              key={column}
                              scope="col"
                              aria-sort={
                                projectSort.column === column
                                  ? projectSort.direction
                                  : "none"
                              }
                              className="px-5 py-3 text-left font-medium"
                            >
                              <button
                                type="button"
                                onClick={() => toggleProjectSort(column)}
                                className={cn(
                                  "inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                  projectSort.column === column &&
                                    "text-foreground",
                                )}
                              >
                                {label}
                                {projectSort.column === column &&
                                  (projectSort.direction === "ascending" ? (
                                    <ArrowUpIcon
                                      className="size-3"
                                      strokeWidth={3}
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ArrowDownIcon
                                      className="size-3"
                                      strokeWidth={3}
                                      aria-hidden="true"
                                    />
                                  ))}
                              </button>
                            </th>
                          ),
                        )}
                        <th className="whitespace-nowrap px-5 py-3 text-center font-medium">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="contents">
                      {sortedProjects.map((project) => {
                        const role = projectRole(project.role);
                        const missing = missingFolders.has(project.path);
                        const otherRole: ProjectRole =
                          role === "author" ? "reviewer" : "author";
                        const ownerRole = [role, otherRole].find(
                          (candidate) => {
                            const owner =
                              projectOwners[
                                projectKey(project.path, candidate)
                              ];
                            return owner && owner !== window.catalex?.windowId;
                          },
                        );
                        const occupied = ownerRole !== undefined;
                        return (
                          <tr
                            key={projectKey(project.path, project.role)}
                            className="group col-span-4 grid grid-cols-subgrid"
                            data-project-path={project.path}
                            data-project-role={role}
                            data-occupied={occupied}
                            data-missing={missing}
                          >
                            <td className="flex items-center rounded-l-xl border border-transparent border-r-0 bg-background px-5 py-3 transition-colors group-hover:border-border/60 group-hover:border-r-0">
                              <Badge
                                variant="outline"
                                className={
                                  role === "reviewer"
                                    ? "border-neutral-600 bg-black text-white"
                                    : "border-transparent bg-neutral-200 text-neutral-900"
                                }
                              >
                                {role === "reviewer" ? "Reviewer" : "Author"}
                              </Badge>
                            </td>
                            <td className="min-w-0 border-transparent border-y bg-background px-5 py-3 align-middle transition-colors group-hover:border-border/60">
                              <Hint
                                content={occupied ? "Go to window" : undefined}
                              >
                                <button
                                  className="flex w-full flex-col items-start text-left"
                                  aria-label={
                                    occupied ? "Go to window" : undefined
                                  }
                                  onClick={() => {
                                    // A project whose folder is gone cannot
                                    // open; it is located again instead.
                                    if (missing) {
                                      setConfigureProject({
                                        ...project,
                                        occupied,
                                        missing,
                                      });
                                      return;
                                    }
                                    if (!occupied) {
                                      void handleOpenRecent(project.path, role);
                                      return;
                                    }
                                    void invoke<boolean>(
                                      "desktop:project:focus",
                                      {
                                        path: project.path,
                                        role: ownerRole,
                                      },
                                    )
                                      .then((focused) => {
                                        if (!focused)
                                          toast.info(
                                            "This project is no longer open in another window.",
                                          );
                                      })
                                      .catch((error) =>
                                        toast.error(String(error)),
                                      );
                                  }}
                                >
                                  <span className="max-w-full truncate font-medium transition-colors group-hover:text-orange-400">
                                    {project.name}
                                  </span>
                                  <span className="max-w-full truncate text-muted-foreground text-xs">
                                    {project.path}
                                  </span>
                                </button>
                              </Hint>
                            </td>
                            <td className="flex items-center border-transparent border-y bg-background px-5 py-3 text-muted-foreground transition-colors group-hover:border-border/60">
                              {occupied ? (
                                <span className="text-orange-600 dark:text-orange-400">
                                  {ownerRole === role
                                    ? "Currently open"
                                    : ownerRole === "author"
                                      ? "Currently open as Author"
                                      : "Currently open as Reviewer"}
                                </span>
                              ) : missing ? (
                                <span className="text-orange-600 dark:text-orange-400">
                                  Folder not found
                                </span>
                              ) : (
                                <>
                                  <span data-project-opened-at>
                                    {formatRecentProjectTimestamp(
                                      project.lastOpened,
                                    )}
                                  </span>
                                  <span data-project-opening-label>
                                    Opening…
                                  </span>
                                </>
                              )}
                            </td>
                            <td className="whitespace-nowrap rounded-r-xl border border-transparent border-l-0 bg-background px-5 py-3 text-center transition-colors group-hover:border-border/60 group-hover:border-l-0">
                              <Hint
                                content={
                                  missing
                                    ? "Locate project folder"
                                    : "Configure project"
                                }
                              >
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`Configure ${project.name}`}
                                  className="text-muted-foreground"
                                  onClick={() =>
                                    setConfigureProject({
                                      ...project,
                                      occupied,
                                      missing,
                                    })
                                  }
                                >
                                  <Settings2Icon className="size-4" />
                                </Button>
                              </Hint>
                              <Hint content="Remove from projects">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={occupied}
                                  className="opacity-70 transition-opacity disabled:opacity-30 enabled:group-hover:opacity-100"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    removeRecentProject(
                                      project.path,
                                      project.role,
                                    );
                                  }}
                                  aria-label={`Remove ${project.name}`}
                                >
                                  <XIcon className="size-4" />
                                </Button>
                              </Hint>
                              <Hint content="Move project to Trash">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={occupied}
                                  aria-label={`Move ${project.name} to Trash`}
                                  className="text-muted-foreground hover:text-destructive"
                                  onClick={() => setTrashProject(project)}
                                >
                                  <Trash2Icon className="size-4" />
                                </Button>
                              </Hint>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <ProjectConfigureDialog
        project={configureProject}
        onClose={() => setConfigureProject(null)}
      />
      <ProjectTrashDialog
        project={trashProject}
        onClose={() => setTrashProject(null)}
        onTrashed={(path) => {
          removeRecentProject(path);
          removeRecentProject(path, "reviewer");
        }}
      />
    </div>
  );
}

// ─── Environment Status ───

function refreshProvider(provider: ChatProvider, force: boolean) {
  const setup = PROVIDER_SETUP_STORES[provider].getState();
  return provider === "antigravity"
    ? setup.refreshModels()
    : setup.checkStatus({ force });
}

function subscribeProviderEnvironment(onStoreChange: () => void) {
  const unsubscribes = [
    useSettingsStore.subscribe(onStoreChange),
    ...PROVIDER_ORDER.map((provider) =>
      PROVIDER_SETUP_STORES[provider].subscribe(onStoreChange),
    ),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

function isAnyEnabledProviderChecking() {
  const enabled = useSettingsStore.getState().enabledProviders;
  return PROVIDER_ORDER.some(
    (provider) =>
      enabled[provider] &&
      PROVIDER_SETUP_STORES[provider].getState().status === "checking",
  );
}

function ProviderStatusRow({ provider }: { provider: ChatProvider }) {
  const store = PROVIDER_SETUP_STORES[provider];
  const status = useStore(store, (state) => state.status);
  const readyDetail = useStore(store, (state) => {
    if ("accountLabel" in state)
      return [state.version, state.accountLabel].filter(Boolean).join(" · ");
    if ("accountEmail" in state)
      return [state.version, state.accountEmail].filter(Boolean).join(" · ");
    return state.version ?? "Ready";
  });
  const ok = status === "ready";
  const label = HARNESSES[provider].label;
  const update = useAvailableCliUpdate(provider);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (update && (await copyUpdateCommand(update.updateCommand))) {
      setCopied(true);
      toast.success("Copied update command");
    }
  };
  return (
    <>
      <StatusRow
        ok={ok}
        okIcon={
          <ProviderIcon
            provider={provider}
            className="size-3.5 shrink-0 text-foreground"
          />
        }
        label={label}
        detail={
          update?.updating ? null : update ? (
            <Hint content={readyDetail}>
              <span className="dark:text-foreground/65">
                {cliVersion(update.installedVersion).replace(/^v/, "")}
              </span>
            </Hint>
          ) : ok ? (
            readyDetail
          ) : status === "checking" ? (
            "Checking"
          ) : (
            "Unavailable"
          )
        }
      >
        {update && provider !== "antigravity" && (
          <Hint
            content={`Update available (${update.installedVersion} → ${update.latestVersion}) · ${update.canUpdateInApp ? "Run" : "Copy"} ${update.updateCommand}`}
          >
            <Button
              variant={update.canUpdateInApp ? "default" : "secondary"}
              size="xs"
              aria-label={
                update.canUpdateInApp
                  ? `Update ${label} to ${update.latestVersion}`
                  : `Copy ${label} update command`
              }
              disabled={update.updating}
              onClick={() =>
                update.canUpdateInApp
                  ? void useCliUpdatesStore.getState().updateProvider(provider)
                  : void copy()
              }
            >
              {update.updating ? (
                <>
                  <LoaderCircleIcon className="animate-spin" />
                  Updating…
                </>
              ) : update.canUpdateInApp ? (
                <>
                  <ArrowUpIcon />
                  {update.latestVersion}
                </>
              ) : copied ? (
                <>
                  <CheckIcon />
                  Copied
                </>
              ) : (
                <>
                  <CopyIcon />
                  {update.latestVersion}
                </>
              )}
            </Button>
          </Hint>
        )}
      </StatusRow>
      {update?.updateError && (
        <div
          role="alert"
          className="wrap-anywhere -mt-1 ml-6 text-foreground/65 text-xs"
        >
          {update.updateError}{" "}
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0"
            onClick={copy}
          >
            Copy command
          </Button>
        </div>
      )}
    </>
  );
}

function EnvironmentStatus({
  installationName,
  savedInstallationMissing,
  texliveStatus,
  texliveCheckFailed,
  texliveChecking,
}: {
  installationName?: string;
  savedInstallationMissing: boolean;
  texliveStatus: TexliveStatus | null;
  texliveCheckFailed: boolean;
  texliveChecking: boolean;
}) {
  const enabledProviders = useSettingsStore((s) => s.enabledProviders);

  const texliveReady = Boolean(texliveStatus?.available);
  const texliveDetail = texliveChecking
    ? "Checking"
    : texliveCheckFailed
      ? "Check failed"
      : savedInstallationMissing
        ? "Saved installation unavailable"
        : texliveReady
          ? `${installationName ?? "LaTeXmk"} · ${texliveStatus?.engines.length ?? 0} engines`
          : texliveStatus?.latexmkAvailable
            ? "Missing engines"
            : "Missing latexmk";

  return (
    <div className="flex w-full flex-col gap-1.5">
      <StatusRow ok={texliveReady} label="LaTeXmk" detail={texliveDetail} />
      {PROVIDER_ORDER.map(
        (provider) =>
          enabledProviders[provider] && (
            <ProviderStatusRow key={provider} provider={provider} />
          ),
      )}
    </div>
  );
}

function StatusRowDetail({ detail }: { detail: React.ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const [open, setOpen] = useState(false);
  const text = typeof detail === "string" ? detail : null;

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !text) {
      setClipped(false);
      setOpen(false);
      return;
    }
    const measure = () => {
      const nextClipped = element.scrollWidth > element.clientWidth;
      setClipped(nextClipped);
      if (!nextClipped) setOpen(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  if (!text) {
    return (
      <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
        {detail}
      </span>
    );
  }

  return (
    <Tooltip
      open={clipped && open}
      onOpenChange={(next) => setOpen(clipped && next)}
    >
      <TooltipTrigger asChild>
        <span
          ref={ref}
          className="min-w-0 flex-1 truncate text-muted-foreground text-xs"
        >
          {text}
        </span>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

function StatusRow({
  ok,
  okIcon,
  label,
  detail,
  children,
}: {
  ok: boolean;
  okIcon?: React.ReactNode;
  label: string;
  detail: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-h-6 min-w-0 items-center",
        children ? "gap-1.5 [&>svg]:mr-1" : "gap-2.5",
      )}
    >
      {ok ? (
        (okIcon ?? (
          <CheckCircle2Icon className="size-3.5 shrink-0 text-foreground" />
        ))
      ) : (
        <CircleIcon className="size-3.5 shrink-0 text-muted-foreground/40" />
      )}
      <span
        className={cn(
          "shrink-0 text-sm",
          ok ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
      <StatusRowDetail detail={detail} />
      {children}
    </div>
  );
}
