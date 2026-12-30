import { PRODUCT_NAME } from "../../../branding";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  HISTORY_CLEAR_DESCRIPTION,
  HISTORY_CLEAR_WARNING,
  HISTORY_CLEAR_PRESERVED,
} from "@/lib/history-confirmation";
import {
  ChevronDownIcon,
  LoaderCircleIcon,
  FolderOpenIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { ButtonGroup } from "@/components/ui/button-group";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useProjectStore } from "@/stores/project-store";
import { Progress } from "@/components/ui/progress";
import { SettingsDropdown } from "./settings-dropdown";
import {
  SettingsEmptyState,
  SettingsIconAction,
  SettingsInput,
  SettingsNotice,
  SettingsUtility,
} from "./settings-primitives";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import type {
  StorageInventory,
  StoredProject,
  StorageAction,
} from "../../../main/managed-storage";

export function formatStorageBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
const SIZE_CLASS =
  "min-w-[6.5ch] whitespace-nowrap text-right font-mono text-xs tabular-nums text-foreground/90";
const BADGE_CLASS =
  "h-[18px] shrink-0 border-border/75 bg-background/70 px-1.5 font-normal text-[11px] leading-none text-muted-foreground";

const ACTIONS: Record<
  StorageAction | "browser",
  { label: string; explanation: string }
> = {
  browser: {
    label: "Clear browser cache",
    explanation:
      "Remove cached app resources and JavaScript code. Settings, sign-ins, saved sessions, and project history are preserved. Resources will be cached again as you use " +
      PRODUCT_NAME +
      ".",
  },
  cache: {
    label: "Clear cache",
    explanation:
      "Remove compiled previews and temporary project cache. " +
      PRODUCT_NAME +
      " will rebuild them when needed. History and saved sessions are preserved.",
  },
  history: {
    label: "Clear history",
    explanation: HISTORY_CLEAR_DESCRIPTION,
  },
  agent: {
    label: "Clear agent data",
    explanation:
      "Permanently remove this project's saved session files and draft workspaces stored by " +
      PRODUCT_NAME +
      ". Existing agent sessions may no longer resume.",
  },
  all: {
    label: "Remove stored data",
    explanation: "Permanently remove:",
  },
};

function withSavedBudgets(
  inventory: StorageInventory,
  budgets: ReadonlyMap<string, number>,
): StorageInventory {
  if (!budgets.size) return inventory;
  return {
    ...inventory,
    projects: inventory.projects.map((project) => {
      const bytes = budgets.get(project.id);
      return bytes === undefined
        ? project
        : { ...project, historyLimitBytes: bytes };
    }),
  };
}

export function StorageSettings({
  requestedProject,
  onRequestedProjectHandled,
}: {
  requestedProject: string | null;
  onRequestedProjectHandled: () => void;
}) {
  const [inventory, setInventory] = useState<StorageInventory | null>(null);
  const [loading, setLoading] = useState(true);
  const calculating = loading && !inventory;
  const unavailable = !loading && !inventory;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const recentProjects = useProjectStore((state) => state.recentProjects);
  const [filter, setFilter] = useState("All");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
    searchTrigger.current?.focus();
  };
  const [query, setQuery] = useState("");
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);
  const [focusedCategory, setFocusedCategory] = useState<string | null>(null);
  const activeCategory = hoveredCategory ?? focusedCategory;
  function categoryEvents(label: string) {
    return {
      onPointerEnter: () => setHoveredCategory(label),
      onPointerLeave: () => setHoveredCategory(null),
      onFocus: () => {
        setHoveredCategory(null);
        setFocusedCategory(label);
      },
      onBlur: () => setFocusedCategory(null),
    };
  }
  const [expanded, setExpanded] = useState(requestedProject);
  const expandedRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!requestedProject) return;
    setFilter("All");
    setQuery("");
    setExpanded(requestedProject);
  }, [requestedProject]);
  useEffect(() => {
    if (
      !requestedProject ||
      !inventory ||
      expanded !== requestedProject ||
      filter !== "All" ||
      query
    )
      return;
    expandedRow.current?.scrollIntoView({ block: "nearest" });
    onRequestedProjectHandled();
  }, [
    requestedProject,
    inventory,
    expanded,
    filter,
    query,
    onRequestedProjectHandled,
  ]);
  const [confirmation, setConfirmation] = useState<{
    project?: StoredProject;
    action: StorageAction | "browser";
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  // Only saves acknowledged during the latest refresh can supersede its budgets.
  const savedBudgets = useRef<Map<string, number> | null>(null);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    const budgets = new Map<string, number>();
    savedBudgets.current = budgets;
    setLoading(true);
    try {
      const result = await invoke<StorageInventory>("desktop:storage:list", {
        recentPaths: recentProjects.map((project) => project.path),
      });
      if (request === generation.current) {
        setInventory(withSavedBudgets(result, budgets));
        setError(null);
      }
    } catch (cause) {
      if (request === generation.current) setError(String(cause));
    } finally {
      if (request === generation.current) {
        savedBudgets.current = null;
        setLoading(false);
      }
    }
  }, [recentProjects]);
  const refreshIfAvailable = useEffectEvent(() => {
    if (!unavailable) void refresh();
  });
  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refreshIfAvailable);
    const stop = listen("project-ownership-changed", refreshIfAvailable);
    return () => {
      generation.current++;
      savedBudgets.current = null;
      window.removeEventListener("focus", refreshIfAvailable);
      void stop.then((unlisten) => unlisten());
    };
  }, [refresh]);

  async function action(
    command: string,
    args:
      | { projectId: string; bytes: number }
      | { projectId?: string; action: StorageAction | "browser" },
    message: string,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await invoke(command, args);
      setConfirmation(null);
      setNotice(message);
      if ("bytes" in args) {
        savedBudgets.current?.set(args.projectId, args.bytes);
        const saved = new Map([[args.projectId, args.bytes]]);
        setInventory((current) => current && withSavedBudgets(current, saved));
      } else {
        await refresh();
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  const projects =
    inventory?.projects
      // Show each project under the name it has on Welcome.
      .map((project) => {
        const listed = recentProjects.find(
          (recent) =>
            (recent.role ?? "author") === project.role &&
            project.paths.includes(recent.path),
        );
        return listed ? { ...project, name: listed.name } : project;
      })
      .filter((project) => {
        const category = !project.sourceAvailable
          ? "Unavailable"
          : project.isRecent
            ? "Active"
            : "Inactive";
        return (
          (filter === "All" || filter === category) &&
          `${project.name} ${project.paths.join(" ")}`
            .toLowerCase()
            .includes(query.toLowerCase())
        );
      }) ?? [];
  const composition = [
    {
      label: "Stored projects",
      bytes:
        inventory?.projects.reduce(
          (sum, project) => sum + project.totalBytes,
          0,
        ) ?? 0,
      color: "bg-[#5b8def] dark:bg-[#60a5fa]",
    },
    {
      label: "Shared app data",
      bytes: inventory?.sharedBytes ?? 0,
      color: "bg-[#34a889] dark:bg-[#34d399]",
    },
    {
      label: "Settings and local data",
      bytes: inventory?.profileBytes ?? 0,
      color: "bg-[#a78bfa] dark:bg-[#c4b5fd]",
    },
    {
      label: "Browser cache",
      bytes: inventory?.browserCacheBytes ?? 0,
      color: "bg-[#d99b43] dark:bg-[#fbbf24]",
    },
  ];
  return (
    <section aria-label="Storage settings">
      <SettingsGroup
        title="App storage"
        titleAction={
          <div className="flex items-center gap-0.5">
            <SettingsIconAction
              title="Refresh storage"
              disabled={loading || busy}
              onClick={() => void refresh()}
            >
              <RefreshCwIcon className={cn(loading && "animate-spin")} />
            </SettingsIconAction>
            <SettingsIconAction
              title="Show storage folder"
              onClick={() =>
                void invoke("desktop:storage:reveal").catch((cause) =>
                  setError(String(cause)),
                )
              }
            >
              <FolderOpenIcon />
            </SettingsIconAction>
          </div>
        }
      >
        <div className="py-3">
          <div className="flex h-6 items-center justify-between">
            <span className="text-muted-foreground text-xs">Total used</span>
            {inventory ? (
              <span className="font-medium font-mono text-foreground text-sm tabular-nums">
                {formatStorageBytes(inventory.totalBytes)}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
                {unavailable ? (
                  "Unavailable"
                ) : (
                  <>
                    <LoaderCircleIcon className="size-3.5 animate-spin" />
                    Calculating…
                  </>
                )}
              </span>
            )}
          </div>
          <div
            role="group"
            aria-label="Storage composition"
            className="mt-2.5 mb-3 flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full bg-muted/80"
          >
            {inventory ? (
              composition.map(
                ({ label, bytes, color }) =>
                  bytes > 0 && (
                    <button
                      key={label}
                      type="button"
                      aria-label={`${label}: ${formatStorageBytes(bytes)}`}
                      {...categoryEvents(label)}
                      className={cn(
                        "h-full min-w-[4px] transition-opacity duration-150",
                        color,
                        activeCategory &&
                          activeCategory !== label &&
                          "opacity-30",
                      )}
                      style={{ flexGrow: bytes }}
                    />
                  ),
              )
            ) : (
              <span
                className={cn(
                  "h-full w-full rounded-full bg-foreground/12",
                  calculating && "animate-pulse",
                )}
              />
            )}
          </div>
          <div className="divide-y divide-border/45">
            {composition.map(({ label, bytes, color }) => (
              <div
                key={label}
                role="group"
                aria-label={label}
                tabIndex={inventory ? 0 : undefined}
                {...(inventory && categoryEvents(label))}
                data-active={activeCategory === label}
                className="-mx-1.5 rounded-md px-1.5 transition-colors data-[active=true]:bg-accent/80"
              >
                <SettingsRow
                  title={label}
                  className="py-1.5"
                  contentClassName="h-7 gap-1.5"
                  icon={
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        color,
                        !inventory && "opacity-35",
                      )}
                    />
                  }
                >
                  {label === "Browser cache" && bytes > 0 && (
                    <SettingsUtility
                      className="px-1.5"
                      aria-label="Clear browser cache"
                      disabled={busy || loading}
                      onClick={() => {
                        setError(null);
                        setConfirmation({ action: "browser" });
                      }}
                    >
                      Clear
                    </SettingsUtility>
                  )}
                  {inventory ? (
                    <span className={SIZE_CLASS}>
                      {formatStorageBytes(bytes)}
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "h-3.5 w-14 rounded bg-muted",
                        calculating && "animate-pulse",
                      )}
                    />
                  )}
                </SettingsRow>
              </div>
            ))}
          </div>
        </div>
      </SettingsGroup>
      <div data-settings-row-id="storage-projects" className="mt-4 scroll-mt-4">
        <SettingsGroup
          title="Stored projects"
          titleAction={
            <div className="flex h-7 items-center gap-1">
              {searchOpen && (
                <SettingsInput
                  inputRef={searchInput}
                  aria-label="Find stored projects"
                  placeholder="Name or path…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      closeSearch();
                    }
                  }}
                  className="motion-safe:fade-in motion-safe:slide-in-from-right-2 h-7 w-44 max-w-[40vw] motion-safe:animate-in"
                  inputClassName="font-normal text-xs"
                />
              )}
              <SettingsIconAction
                ref={searchTrigger}
                title={
                  searchOpen ? "Close project search" : "Search stored projects"
                }
                aria-expanded={searchOpen}
                onClick={() =>
                  searchOpen ? closeSearch() : setSearchOpen(true)
                }
              >
                {searchOpen ? <XIcon /> : <SearchIcon />}
              </SettingsIconAction>
            </div>
          }
          headerSlot={
            <ButtonGroup
              aria-label="Filter stored projects"
              className="grid w-full grid-cols-4 gap-0.5"
              selection={{
                compactLabel: "Filter",
                value: filter,
                onValueChange: setFilter,
                options: ["All", "Active", "Inactive", "Unavailable"].map(
                  (value) => ({ label: value, value }),
                ),
              }}
            />
          }
        >
          {notice && (
            <SettingsNotice tone="success">
              <span role="status">{notice}</span>
            </SettingsNotice>
          )}
          {error && !confirmation && (
            <SettingsNotice tone="error">
              <span role="alert">{error}</span>
            </SettingsNotice>
          )}
          {calculating && (
            <div aria-hidden="true">
              {[0, 1, 2].map((index) => (
                <div
                  key={index}
                  className="flex h-[58px] items-center gap-2 border-border/45 border-t first:border-t-0"
                >
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="h-3.5 w-36 animate-pulse rounded bg-muted" />
                      <span className="h-4 w-12 animate-pulse rounded bg-muted/80" />
                    </div>
                    <span className="block h-3 w-44 max-w-full animate-pulse rounded bg-muted/75" />
                  </div>
                  <span className="h-3.5 w-14 animate-pulse rounded bg-muted" />
                  <span className="size-7 animate-pulse rounded-md bg-muted/70" />
                  <span className="size-7 animate-pulse rounded-md bg-muted/70" />
                </div>
              ))}
            </div>
          )}
          {inventory && projects.length === 0 && (
            <SettingsEmptyState>
              {query || filter !== "All"
                ? "No matching projects."
                : "No stored projects yet."}
            </SettingsEmptyState>
          )}
          {projects.map((project) => {
            const isExpanded = expanded === project.id;
            const disabled = busy || project.isOpen;
            const budgetOptions = [
              ...new Set(
                [100, 250, 500, 1024]
                  .map((size) => size * 1024 ** 2)
                  .concat(project.historyLimitBytes),
              ),
            ].sort((a, b) => a - b);
            return (
              <div
                key={project.id}
                ref={isExpanded ? expandedRow : null}
                data-testid={`stored-project-${project.id}`}
                className="border-border/45 border-t first:border-t-0"
              >
                <div className="flex h-[58px] items-center gap-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-sm">
                      <span
                        className="truncate font-normal text-foreground"
                        title={project.name}
                      >
                        {project.name}
                      </span>
                      <Badge variant="outline" className={BADGE_CLASS}>
                        {project.role === "reviewer" ? "Reviewer" : "Author"}
                      </Badge>
                      {project.isOpen ? (
                        <Badge
                          variant="secondary"
                          className="h-[18px] shrink-0 bg-muted px-1.5 font-normal text-[11px] text-foreground/80"
                        >
                          Open
                        </Badge>
                      ) : !project.sourceAvailable ? (
                        <Badge variant="outline" className={BADGE_CLASS}>
                          Folder unavailable
                        </Badge>
                      ) : project.duplicate ? (
                        <Hint content="An earlier project for this folder and role is the one that opens.">
                          <Badge variant="outline" className={BADGE_CLASS}>
                            Duplicate
                          </Badge>
                        </Hint>
                      ) : null}
                    </div>
                    <Hint content={project.paths[0]}>
                      <div className="mt-0.5 truncate font-mono text-muted-foreground text-xs">
                        {project.paths[0] ?? "Source folder unknown"}
                      </div>
                    </Hint>
                  </div>
                  <Button
                    variant="ghost"
                    className="h-7 shrink-0 gap-1.5 rounded-md px-1.5 font-normal"
                    aria-label={`Storage details for ${project.name}`}
                    aria-expanded={isExpanded}
                    aria-controls={`storage-details-${project.id}`}
                    onClick={() => setExpanded(isExpanded ? null : project.id)}
                  >
                    <span className="min-w-[8.5ch] whitespace-nowrap text-right font-mono text-xs tabular-nums">
                      {formatStorageBytes(project.totalBytes)}
                    </span>
                    <ChevronDownIcon
                      className={`size-3.5 transition-transform ${isExpanded ? "rotate-180" : ""}`}
                    />
                  </Button>
                  <SettingsIconAction
                    title="Show stored files"
                    onClick={() =>
                      void invoke("desktop:storage:reveal", {
                        projectId: project.id,
                      }).catch((cause) => setError(String(cause)))
                    }
                  >
                    <FolderOpenIcon />
                  </SettingsIconAction>
                  <SettingsIconAction
                    title="Remove stored data"
                    aria-label="Remove stored data…"
                    className="hover:text-destructive"
                    disabled={disabled}
                    onClick={() => {
                      setError(null);
                      setConfirmation({ project, action: "all" });
                    }}
                  >
                    <Trash2Icon />
                  </SettingsIconAction>
                </div>
                {isExpanded && (
                  <div
                    id={`storage-details-${project.id}`}
                    className="border-border/35 border-t pb-2 pl-2.5"
                  >
                    <SettingsRow
                      title="History budget"
                      className="pb-1.5"
                      help="The budget applies to this project's history. The latest 50 checkpoints and labeled versions are retained, so usage can exceed it."
                      status={
                        <span className="whitespace-nowrap font-mono tabular-nums">
                          {formatStorageBytes(project.historyBytes)} used
                        </span>
                      }
                      secondary={
                        !disabled &&
                        project.historyBytes > 0 && (
                          <SettingsUtility
                            className="px-1.5"
                            aria-label="Clear history"
                            onClick={() => {
                              setError(null);
                              setConfirmation({ project, action: "history" });
                            }}
                          >
                            Clear
                          </SettingsUtility>
                        )
                      }
                    >
                      <SettingsDropdown
                        technical
                        ariaLabel={`History budget for ${project.name}`}
                        options={budgetOptions.map((bytes) => ({
                          value: String(bytes),
                          label: formatStorageBytes(bytes),
                        }))}
                        value={String(project.historyLimitBytes)}
                        disabled={disabled}
                        onChange={(value) =>
                          void action(
                            "desktop:storage:limit",
                            { projectId: project.id, bytes: Number(value) },
                            "History budget saved. Cleanup runs on the next snapshot.",
                          )
                        }
                      />
                    </SettingsRow>
                    <div className="pb-3">
                      <Progress
                        aria-label={`History storage for ${project.name}`}
                        value={Math.min(
                          100,
                          Math.max(
                            0,
                            (project.historyBytes /
                              Math.max(1, project.historyLimitBytes)) *
                              100,
                          ),
                        )}
                        aria-valuetext={`${formatStorageBytes(project.historyBytes)} used of ${formatStorageBytes(project.historyLimitBytes)} budget`}
                        className="h-1.5 bg-muted [&_[data-slot=progress-indicator]]:bg-[#5b8def] dark:[&_[data-slot=progress-indicator]]:bg-[#60a5fa]"
                      />
                      {project.historyBytes > project.historyLimitBytes && (
                        <p className="pt-1 text-right text-muted-foreground text-xs">
                          {formatStorageBytes(
                            project.historyBytes - project.historyLimitBytes,
                          )}{" "}
                          over budget
                        </p>
                      )}
                    </div>

                    {(
                      [
                        ["agent", "Agent data", project.agentBytes],
                        ["cache", "Cache", project.cacheBytes],
                      ] as const
                    ).map(([key, label, bytes]) => (
                      <SettingsRow
                        title={label}
                        key={key}
                        contentClassName="gap-1.5"
                      >
                        {bytes > 0 && (
                          <SettingsUtility
                            className="px-1.5"
                            aria-label={ACTIONS[key].label}
                            disabled={disabled}
                            onClick={() => {
                              setError(null);
                              setConfirmation({ project, action: key });
                            }}
                          >
                            Clear
                          </SettingsUtility>
                        )}
                        <span className={SIZE_CLASS}>
                          {formatStorageBytes(bytes)}
                        </span>
                      </SettingsRow>
                    ))}
                    <SettingsRow title="Other project data">
                      <span className={SIZE_CLASS}>
                        {formatStorageBytes(project.otherBytes)}
                      </span>
                    </SettingsRow>
                  </div>
                )}
              </div>
            );
          })}
        </SettingsGroup>
      </div>
      <Dialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setConfirmation(null);
            setError(null);
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onInteractOutside={(event) => {
            if (busy) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {confirmation
                ? `${ACTIONS[confirmation.action].label}?`
                : "Manage stored data"}
            </DialogTitle>
            <DialogDescription asChild>
              <div>
                {confirmation && (
                  <>
                    <span className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                      {confirmation.project?.name ??
                        `All ${PRODUCT_NAME} windows`}
                      {confirmation.project && (
                        <Badge variant="outline">
                          {confirmation.project.role === "reviewer"
                            ? "Reviewer"
                            : "Author"}
                        </Badge>
                      )}
                    </span>
                    <span className="mt-2 block">
                      {ACTIONS[confirmation.action].explanation}
                      {confirmation.action === "history" && (
                        <>
                          {" "}
                          <strong className="font-semibold text-foreground">
                            {HISTORY_CLEAR_WARNING}
                          </strong>
                        </>
                      )}
                    </span>
                    {confirmation.action === "all" && (
                      <ul className="mt-2 list-disc space-y-1 pl-5">
                        {confirmation.project?.role === "reviewer" ? (
                          <>
                            <li>All reviews in this reviewer project</li>
                            <li>Stage documents, final reviews and traces</li>
                            <li>
                              Discussions, decisions, scores and PDF comments
                            </li>
                            <li>Agent draft worktrees</li>
                          </>
                        ) : (
                          <>
                            <li>Human and agent comments</li>
                            <li>Automatic history</li>
                            <li>Saved sessions and draft workspaces</li>
                          </>
                        )}
                        <li>Cache</li>
                      </ul>
                    )}
                    {confirmation.action === "all" ? (
                      <>
                        <span className="mt-2 block">Will not be deleted:</span>
                        <ul className="mt-2 list-disc space-y-1 pl-5">
                          <li>Source files</li>
                          <li>Project Git repository</li>
                          {confirmation.project?.role === "reviewer" && (
                            <>
                              <li>Author-mode data</li>
                              <li>Application settings</li>
                            </>
                          )}
                        </ul>
                        {confirmation.project?.role === "reviewer" && (
                          <span className="mt-2 block">
                            Reopening creates a fresh review.
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="mt-2 block">
                        {confirmation.action === "history"
                          ? HISTORY_CLEAR_PRESERVED
                          : "Your source files and project Git repository will not be changed."}
                      </span>
                    )}
                  </>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmation(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || !confirmation}
              onClick={() =>
                confirmation &&
                void action(
                  confirmation.action === "browser"
                    ? "desktop:storage:clear-browser-cache"
                    : "desktop:storage:clear",
                  {
                    projectId: confirmation.project?.id,
                    action: confirmation.action,
                  },
                  confirmation.action === "browser"
                    ? "Browser cache cleared. Some cache may be recreated while " +
                        PRODUCT_NAME +
                        " is running."
                    : `${ACTIONS[confirmation.action].label} completed for ${confirmation.project?.name}.`,
                )
              }
            >
              {busy
                ? "Working…"
                : confirmation
                  ? ACTIONS[confirmation.action].label
                  : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
