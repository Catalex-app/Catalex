import { CheckboxIndicator } from "@/components/ui/checkbox";
import { Hint } from "@/components/ui/tooltip";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { invoke } from "@/lib/desktop/core";
import { open as openExternal } from "@/lib/desktop/shell";
import {
  ArrowRightIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleXIcon,
  CloudIcon,
  ExternalLinkIcon,
  GithubIcon,
  GitBranchIcon,
  LaptopIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SaveIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogIconHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  formatGitCommand,
  GitCommandDisclosure,
} from "./git-command-disclosure";

interface GitCommandResult {
  success: boolean;
  message: string;
}

interface GitRemoteEntry {
  name: string;
  url: string;
  local_branch: string | null;
  remote_branch: string | null;
}

interface GitRemoteConfiguration {
  remotes: GitRemoteEntry[];
  local_branches: string[];
  current_branch: string | null;
  head_unborn: boolean;
}

interface GitRemoteInspection {
  branches: string[];
}

interface DraftRemoteEntry extends GitRemoteEntry {
  draftId: string;
  originalName: string | null;
  changed: boolean;
  deleted: boolean;
}

interface GitSetupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectPath: string;
  hasRepository: boolean;
  showGitCommand: boolean;
  onShowGitCommandChange: (expanded: boolean) => void;
  onRepositoryReady: () => Promise<void>;
}

type RemoteAction = "apply" | "discard";
type RemoteEditorTarget =
  | { kind: "existing"; id: string }
  | { kind: "new"; id: string }
  | null;

function formatError(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  return "Git setup failed.";
}

function preferredRemoteBranch(
  branches: string[],
  preferredBranch?: string | null,
): string {
  if (preferredBranch && branches.includes(preferredBranch)) {
    return preferredBranch;
  }
  return (
    branches.find((branch) => branch === "master") ??
    branches.find((branch) => branch === "main") ??
    branches[0] ??
    ""
  );
}

function remoteChanged(remote: GitRemoteEntry, original?: GitRemoteEntry) {
  return (
    !original ||
    original.name !== remote.name ||
    original.url !== remote.url ||
    original.local_branch !== remote.local_branch ||
    original.remote_branch !== remote.remote_branch
  );
}

function editorDraft(
  target: RemoteEditorTarget,
  canSave: boolean,
  entry: GitRemoteEntry,
  current: DraftRemoteEntry | undefined,
  configuration: GitRemoteConfiguration | null,
): DraftRemoteEntry | null {
  if (!target || !canSave) return null;
  const originalName = current?.originalName ?? null;
  const original = configuration?.remotes.find(
    (remote) => remote.name === originalName,
  );
  return {
    ...entry,
    draftId: target.id,
    originalName,
    changed: remoteChanged(entry, original),
    deleted: false,
  };
}

function remoteCommands(
  remote: DraftRemoteEntry,
  unbornBranch: string | null,
): string[] {
  if (remote.deleted) {
    return [
      formatGitCommand([
        "remote",
        "remove",
        remote.originalName ?? remote.name,
      ]),
    ];
  }

  const commands: string[] = [];
  if (!remote.originalName) {
    commands.push(formatGitCommand(["remote", "add", remote.name, remote.url]));
  } else {
    if (remote.originalName !== remote.name) {
      commands.push(
        formatGitCommand([
          "remote",
          "rename",
          remote.originalName,
          remote.name,
        ]),
      );
    }
    commands.push(
      formatGitCommand(["remote", "set-url", remote.name, remote.url]),
    );
  }
  if (remote.local_branch && remote.remote_branch) {
    commands.push(
      formatGitCommand([
        "fetch",
        remote.name,
        `refs/heads/${remote.remote_branch}:refs/remotes/${remote.name}/${remote.remote_branch}`,
      ]),
    );
    if (remote.local_branch === unbornBranch) {
      commands.push(
        formatGitCommand([
          "config",
          `branch.${unbornBranch}.remote`,
          remote.name,
        ]),
        formatGitCommand([
          "config",
          `branch.${unbornBranch}.merge`,
          `refs/heads/${remote.remote_branch}`,
        ]),
      );
    } else {
      commands.push(
        formatGitCommand([
          "branch",
          "--set-upstream-to",
          `${remote.name}/${remote.remote_branch}`,
          remote.local_branch,
        ]),
      );
    }
  }
  return commands;
}

const DEFAULT_GITIGNORE = `# Editor and OS files
.DS_Store
Thumbs.db

# LaTeX build files
*.aux
*.bbl
*.blg
*.fdb_latexmk
*.fls
*.log
*.out
*.synctex.gz
*.toc`;

export function GitSetupDialog({
  open,
  onOpenChange,
  projectPath,
  hasRepository,
  showGitCommand,
  onShowGitCommandChange,
  onRepositoryReady,
}: GitSetupDialogProps) {
  const [remoteEditorTarget, setRemoteEditorTarget] =
    useState<RemoteEditorTarget>(null);
  const [remoteConfiguration, setRemoteConfiguration] =
    useState<GitRemoteConfiguration | null>(null);
  const [draftRemotes, setDraftRemotes] = useState<DraftRemoteEntry[]>([]);
  const [selectedRemoteIds, setSelectedRemoteIds] = useState<string[]>([]);
  const [remoteAction, setRemoteAction] = useState<RemoteAction>("apply");
  const [isLoadingRemotes, setIsLoadingRemotes] = useState(false);
  const editingRemote =
    remoteEditorTarget?.kind === "existing"
      ? draftRemotes.find((remote) => remote.draftId === remoteEditorTarget.id)
      : undefined;
  const originalRemoteName = editingRemote?.name;
  const [remoteName, setRemoteName] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [selectedLocalBranch, setSelectedLocalBranch] = useState("");
  const [selectedRemoteBranch, setSelectedRemoteBranch] = useState("");
  const [remoteInspection, setRemoteInspection] =
    useState<GitRemoteInspection | null>(null);
  const [isInspectingRemote, setIsInspectingRemote] = useState(false);
  const [inspectionError, setInspectionError] = useState<string | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const [includeGitignore, setIncludeGitignore] = useState(true);
  const [gitignoreContent, setGitignoreContent] = useState(DEFAULT_GITIGNORE);
  const inspectionTimer = useRef<number | undefined>(undefined);
  const inspectRequestIdRef = useRef(0);
  const draftRemoteIdRef = useRef(0);

  const clearRemoteInspection = useCallback(() => {
    window.clearTimeout(inspectionTimer.current);
    inspectRequestIdRef.current += 1;
    setRemoteInspection(null);
    setSelectedRemoteBranch("");
    setInspectionError(null);
    setIsInspectingRemote(false);
  }, []);

  const inspectRemote = useCallback(
    async (nextRemoteUrl: string, preferredBranch?: string | null) => {
      window.clearTimeout(inspectionTimer.current);
      const trimmedRemoteUrl = nextRemoteUrl.trim();
      if (!trimmedRemoteUrl) return;
      const requestId = ++inspectRequestIdRef.current;
      setIsInspectingRemote(true);
      setInspectionError(null);
      setRemoteInspection(null);
      setSelectedRemoteBranch("");
      try {
        const inspection = await invoke<GitRemoteInspection>(
          "git_remote_inspect",
          { remoteUrl: trimmedRemoteUrl },
        );
        if (inspectRequestIdRef.current !== requestId) return;
        setRemoteInspection(inspection);
        setSelectedRemoteBranch(
          preferredRemoteBranch(inspection.branches, preferredBranch),
        );
      } catch (error) {
        if (inspectRequestIdRef.current !== requestId) return;
        setInspectionError(formatError(error));
      } finally {
        if (inspectRequestIdRef.current === requestId) {
          setIsInspectingRemote(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (
      !open ||
      !remoteEditorTarget ||
      remoteInspection ||
      isInspectingRemote ||
      inspectionError
    ) {
      return;
    }
    const url = remoteUrl.trim();
    if (
      !url.includes("://") &&
      !/^(?:[^\s@]+@[^\s:]+:.+|(?:~|\.{1,2})?\/)/.test(url)
    ) {
      return;
    }
    inspectionTimer.current = window.setTimeout(
      () => void inspectRemote(url),
      400,
    );
    return () => window.clearTimeout(inspectionTimer.current);
  }, [
    open,
    remoteEditorTarget,
    remoteUrl,
    remoteInspection,
    isInspectingRemote,
    inspectionError,
    inspectRemote,
  ]);

  const openRemoteEditor = useCallback(
    (
      configuration: GitRemoteConfiguration | null,
      defaultName: string,
      remote?: DraftRemoteEntry,
    ) => {
      clearRemoteInspection();
      setRemoteAction("apply");
      setRemoteName(remote?.name ?? defaultName);
      setRemoteUrl(remote?.url ?? "");
      setSelectedLocalBranch(
        remote?.local_branch ??
          configuration?.current_branch ??
          configuration?.local_branches[0] ??
          (hasRepository ? "" : "main"),
      );
      setRemoteEditorTarget(
        remote
          ? { kind: "existing", id: remote.draftId }
          : { kind: "new", id: `new:${++draftRemoteIdRef.current}` },
      );
      if (remote?.url) void inspectRemote(remote.url, remote.remote_branch);
    },
    [clearRemoteInspection, hasRepository, inspectRemote],
  );

  function showRemoteForm(remote?: DraftRemoteEntry) {
    const hasOrigin = draftRemotes.some(
      (draft) => !draft.deleted && draft.name === "origin",
    );
    openRemoteEditor(
      remoteConfiguration,
      hasRepository && hasOrigin ? "" : "origin",
      remote,
    );
  }

  useEffect(() => {
    if (!open) return;
    setRemoteEditorTarget(null);
    setRemoteConfiguration(null);
    setDraftRemotes([]);
    setSelectedRemoteIds([]);
    setRemoteAction("apply");
    setRemoteName(hasRepository ? "" : "origin");
    setRemoteUrl("");
    setSelectedLocalBranch(hasRepository ? "" : "main");
    setIncludeGitignore(true);
    setGitignoreContent(DEFAULT_GITIGNORE);
    clearRemoteInspection();
    if (!hasRepository) {
      setIsLoadingRemotes(false);
      return;
    }

    let cancelled = false;
    setIsLoadingRemotes(true);
    void invoke<GitRemoteConfiguration>("git_project_remote_configuration", {
      projectRoot: projectPath,
    })
      .then((configuration) => {
        if (cancelled) return;
        setRemoteConfiguration(configuration);
        setDraftRemotes(
          configuration.remotes.map((remote) => ({
            ...remote,
            draftId: remote.name,
            originalName: remote.name,
            changed: false,
            deleted: false,
          })),
        );
        if (configuration.remotes.length === 0) {
          openRemoteEditor(configuration, "origin");
        }
      })
      .catch((error) => {
        if (!cancelled) toast.error(formatError(error));
      })
      .finally(() => {
        if (!cancelled) setIsLoadingRemotes(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    clearRemoteInspection,
    hasRepository,
    openRemoteEditor,
    open,
    projectPath,
  ]);

  const hasRemoteBranches = (remoteInspection?.branches.length ?? 0) > 0;
  const canSaveRemote =
    Boolean(remoteName.trim()) &&
    Boolean(remoteUrl.trim()) &&
    !isWorking &&
    Boolean(remoteInspection) &&
    !isInspectingRemote &&
    (!hasRemoteBranches ||
      (Boolean(selectedLocalBranch) && Boolean(selectedRemoteBranch)));
  const candidate = editorDraft(
    remoteEditorTarget,
    canSaveRemote,
    {
      name: remoteName.trim(),
      url: remoteUrl.trim(),
      local_branch: hasRemoteBranches ? selectedLocalBranch : null,
      remote_branch: hasRemoteBranches ? selectedRemoteBranch : null,
    },
    editingRemote,
    remoteConfiguration,
  );

  function saveRemote() {
    if (!candidate) return;
    if (hasRepository) {
      setDraftRemotes((current) =>
        remoteEditorTarget?.kind === "new"
          ? [...current, candidate]
          : current.map((remote) =>
              remote.draftId === candidate.draftId ? candidate : remote,
            ),
      );
      setSelectedRemoteIds((current) => {
        const others = current.filter((id) => id !== candidate.draftId);
        return candidate.changed ? [...others, candidate.draftId] : others;
      });
    } else {
      setDraftRemotes([{ ...candidate, changed: false }]);
    }
    cancelRemoteEdit();
  }

  const pendingRemotes = draftRemotes.filter((remote) => remote.changed);
  const selectedPendingRemotes = pendingRemotes.filter((remote) =>
    selectedRemoteIds.includes(remote.draftId),
  );
  const selectedPendingCount = selectedPendingRemotes.length;
  const effectiveApplyRemotes = selectedPendingRemotes.filter(
    (remote) => remote.draftId !== remoteEditorTarget?.id,
  );
  if (candidate?.changed) effectiveApplyRemotes.push(candidate);
  effectiveApplyRemotes.sort(
    (left, right) => Number(right.deleted) - Number(left.deleted),
  );
  const canApply =
    !isWorking &&
    (!remoteEditorTarget || canSaveRemote) &&
    effectiveApplyRemotes.length > 0;
  const canDiscard =
    !isWorking && !remoteEditorTarget && selectedPendingCount > 0;
  const canContinue = remoteAction === "apply" ? canApply : canDiscard;
  const unbornBranch = remoteConfiguration?.head_unborn
    ? remoteConfiguration.current_branch
    : null;
  const remoteActionCommands =
    remoteAction === "apply"
      ? effectiveApplyRemotes.flatMap((remote) =>
          remoteCommands(remote, unbornBranch),
        )
      : [];
  const effectiveInitialRemoteDraft = hasRepository
    ? null
    : remoteEditorTarget
      ? candidate
      : draftRemotes[0];
  const canInitialize = !isWorking && (!remoteEditorTarget || canSaveRemote);
  const initialSetupCommands = [
    formatGitCommand(["init", "-b", "main"]),
    ...(effectiveInitialRemoteDraft
      ? remoteCommands(effectiveInitialRemoteDraft, "main")
      : []),
  ];

  const deleteRemoteDraft = useCallback(
    (remoteToDelete: DraftRemoteEntry) => {
      if (!remoteToDelete.originalName) {
        setSelectedRemoteIds((selected) =>
          selected.filter((id) => id !== remoteToDelete.draftId),
        );
      }
      if (remoteToDelete.originalName) {
        setSelectedRemoteIds((selected) =>
          selected.includes(remoteToDelete.draftId)
            ? selected
            : [...selected, remoteToDelete.draftId],
        );
      }
      setDraftRemotes((current) => {
        const target = current.find(
          (remote) => remote.draftId === remoteToDelete.draftId,
        );
        if (!target) return current;
        if (!target.originalName) {
          return current.filter(
            (remote) => remote.draftId !== remoteToDelete.draftId,
          );
        }
        return current.map((remote) =>
          remote.draftId === remoteToDelete.draftId
            ? { ...remote, changed: true, deleted: true }
            : remote,
        );
      });
      setRemoteEditorTarget(null);
      clearRemoteInspection();
    },
    [clearRemoteInspection],
  );

  const restoreRemoteDraft = useCallback(
    (remoteToRestore: DraftRemoteEntry) => {
      const original = remoteToRestore.originalName
        ? remoteConfiguration?.remotes.find(
            (entry) => entry.name === remoteToRestore.originalName,
          )
        : null;
      const changed = remoteChanged(remoteToRestore, original ?? undefined);
      setDraftRemotes((current) =>
        current.map((remote) =>
          remote.draftId === remoteToRestore.draftId
            ? { ...remote, deleted: false, changed }
            : remote,
        ),
      );
      setSelectedRemoteIds((current) =>
        changed
          ? current.includes(remoteToRestore.draftId)
            ? current
            : [...current, remoteToRestore.draftId]
          : current.filter((id) => id !== remoteToRestore.draftId),
      );
    },
    [remoteConfiguration],
  );

  async function continueRemoteAction() {
    if (!canContinue) return;
    if (remoteAction === "discard") {
      const discardedRemoteIds = new Set(
        selectedPendingRemotes.map((remote) => remote.draftId),
      );
      setDraftRemotes((current) =>
        current.flatMap((remote) => {
          if (!selectedRemoteIds.includes(remote.draftId) || !remote.changed) {
            return [remote];
          }
          if (!remote.originalName) return [];
          const original = remoteConfiguration?.remotes.find(
            (entry) => entry.name === remote.originalName,
          );
          return original
            ? [
                {
                  ...original,
                  draftId: remote.draftId,
                  originalName: original.name,
                  changed: false,
                  deleted: false,
                },
              ]
            : [];
        }),
      );
      setSelectedRemoteIds((current) =>
        current.filter((id) => !discardedRemoteIds.has(id)),
      );
      if (pendingRemotes.length === selectedPendingRemotes.length) {
        onOpenChange(false);
      }
      return;
    }

    setIsWorking(true);
    try {
      for (const remote of effectiveApplyRemotes) {
        if (remote.deleted) {
          await invoke<GitCommandResult>("git_project_delete_remote", {
            projectRoot: projectPath,
            remoteName: remote.originalName ?? remote.name,
          });
          setDraftRemotes((current) =>
            current.filter((entry) => entry.draftId !== remote.draftId),
          );
          setSelectedRemoteIds((current) =>
            current.filter((id) => id !== remote.draftId),
          );
          setRemoteConfiguration((current) =>
            current
              ? {
                  ...current,
                  remotes: current.remotes.filter(
                    (entry) => entry.name !== remote.originalName,
                  ),
                }
              : current,
          );
          continue;
        }

        await invoke<GitCommandResult>("git_project_save_remote", {
          projectRoot: projectPath,
          originalRemoteName: remote.originalName,
          remoteName: remote.name,
          remoteUrl: remote.url,
          localBranch: remote.local_branch,
          upstreamBranch: remote.remote_branch,
        });
        const applied = {
          ...remote,
          originalName: remote.name,
          changed: false,
        };
        setDraftRemotes((current) =>
          current.some((entry) => entry.draftId === remote.draftId)
            ? current.map((entry) =>
                entry.draftId === remote.draftId ? applied : entry,
              )
            : [...current, applied],
        );
        setSelectedRemoteIds((current) =>
          current.filter((id) => id !== remote.draftId),
        );
        setRemoteConfiguration((current) => {
          if (!current) return current;
          const appliedRemote: GitRemoteEntry = {
            name: remote.name,
            url: remote.url,
            local_branch: remote.local_branch,
            remote_branch: remote.remote_branch,
          };
          const hasOriginal = remote.originalName
            ? current.remotes.some(
                (entry) => entry.name === remote.originalName,
              )
            : false;
          return {
            ...current,
            remotes: hasOriginal
              ? current.remotes.map((entry) =>
                  entry.name === remote.originalName ? appliedRemote : entry,
                )
              : [...current.remotes, appliedRemote],
          };
        });
      }
      if (candidate && !candidate.changed) {
        // Reverting an earlier staged edit needs no Git command.
        saveRemote();
      } else {
        cancelRemoteEdit();
      }
      await onRepositoryReady();
      toast.success(
        effectiveApplyRemotes.length === 1
          ? "Git remote change applied"
          : `${effectiveApplyRemotes.length} Git remote changes applied`,
      );
      if (
        !pendingRemotes.some(
          (remote) =>
            remote.draftId !== candidate?.draftId &&
            !selectedRemoteIds.includes(remote.draftId),
        )
      ) {
        onOpenChange(false);
      }
    } catch (error) {
      toast.error(formatError(error));
    } finally {
      setIsWorking(false);
    }
  }

  const openGithubNewRepository = useCallback(async () => {
    try {
      await openExternal("https://github.com/new");
    } catch (error) {
      toast.error(formatError(error));
    }
  }, []);

  const cancelRemoteEdit = useCallback(() => {
    clearRemoteInspection();
    setRemoteEditorTarget(null);
  }, [clearRemoteInspection]);

  async function completeInitialSetup() {
    if (!canInitialize) return;
    setIsWorking(true);
    try {
      await invoke<GitCommandResult>("git_project_complete_setup", {
        projectRoot: projectPath,
        gitignoreContent: includeGitignore
          ? gitignoreContent.trim() || DEFAULT_GITIGNORE
          : null,
      });
      if (effectiveInitialRemoteDraft) {
        await invoke<GitCommandResult>("git_project_connect_remote", {
          projectRoot: projectPath,
          remoteUrl: effectiveInitialRemoteDraft.url,
          remoteName: effectiveInitialRemoteDraft.name,
          upstreamBranch: effectiveInitialRemoteDraft.remote_branch,
        });
      }
      onOpenChange(false);
      await onRepositoryReady();
      toast.success(
        effectiveInitialRemoteDraft
          ? `Git repository initialized and connected to ${effectiveInitialRemoteDraft.name}`
          : "Git repository initialized on main",
      );
    } catch (error) {
      toast.error(formatError(error));
    } finally {
      setIsWorking(false);
    }
  }

  const remoteEditorContent = (
    <div
      className="space-y-2"
      data-testid={
        originalRemoteName
          ? `git-remote-editor-${originalRemoteName}`
          : "git-remote-editor-new"
      }
    >
      <div className="flex items-center gap-2">
        <label
          htmlFor="git-remote-name"
          className="w-12 shrink-0 font-semibold text-foreground text-sm"
        >
          Name:
        </label>
        <Input
          id="git-remote-name"
          value={remoteName}
          onChange={(event) => setRemoteName(event.target.value)}
          placeholder="origin"
          className="h-8 min-w-0 flex-1 rounded-lg bg-background dark:bg-muted"
          disabled={isWorking}
          autoFocus={!remoteName}
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <label
            htmlFor="git-remote-url"
            className="w-12 shrink-0 font-semibold text-foreground text-sm"
          >
            URL:
          </label>
          <div className="relative min-w-0 flex-1">
            <Input
              id="git-remote-url"
              value={remoteUrl}
              onChange={(event) => {
                setRemoteUrl(event.target.value);
                clearRemoteInspection();
              }}
              placeholder="https://github.com/you/project.git"
              className="h-8 rounded-lg bg-background pr-10 dark:bg-muted"
              disabled={isWorking}
              autoFocus={Boolean(remoteName)}
              onBlur={() => {
                if (!remoteInspection && !isInspectingRemote) {
                  void inspectRemote(remoteUrl);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isInspectingRemote) {
                  event.preventDefault();
                  void inspectRemote(remoteUrl);
                }
              }}
            />
            {remoteUrl.trim() ? (
              <span
                role="status"
                className="pointer-events-none absolute inset-y-0 right-3 flex items-center"
                aria-label={
                  isInspectingRemote
                    ? "Verifying remote"
                    : inspectionError
                      ? "Remote verification failed"
                      : remoteInspection
                        ? "Remote verified"
                        : undefined
                }
              >
                {isInspectingRemote ? (
                  <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
                ) : inspectionError ? (
                  <CircleXIcon className="size-4 text-destructive" />
                ) : remoteInspection ? (
                  <CircleCheckIcon className="size-4 text-emerald-600" />
                ) : null}
              </span>
            ) : null}
          </div>
        </div>
        {inspectionError ? (
          <div className="pl-14 text-destructive text-xs">
            {inspectionError}
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <LaptopIcon
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          {hasRepository ? (
            <Select
              value={selectedLocalBranch || undefined}
              onValueChange={setSelectedLocalBranch}
              disabled={
                isWorking || !remoteConfiguration?.local_branches.length
              }
            >
              <SelectTrigger
                aria-label="Local branch"
                className="h-8 w-full rounded-lg bg-background shadow-none dark:bg-muted"
              >
                <SelectValue placeholder="Local branch" />
              </SelectTrigger>
              <SelectContent className="rounded-xl" position="popper">
                {remoteConfiguration?.local_branches.map((branch) => (
                  <SelectItem key={branch} value={branch}>
                    {branch}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              aria-label="Local branch"
              value="main"
              disabled
              className="h-8 w-full rounded-lg bg-muted-foreground/10 font-mono text-muted-foreground shadow-none"
            />
          )}
        </div>
        <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <CloudIcon
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <Select
            value={selectedRemoteBranch}
            onValueChange={setSelectedRemoteBranch}
            disabled={!hasRemoteBranches || isInspectingRemote || isWorking}
          >
            <SelectTrigger
              aria-label="Remote branch"
              className="h-8 w-full rounded-lg bg-background shadow-none disabled:opacity-60 data-[placeholder]:text-foreground max-sm:gap-1 max-sm:px-2 dark:bg-muted"
            >
              <SelectValue
                placeholder={
                  isInspectingRemote
                    ? "Verifying..."
                    : remoteInspection && !hasRemoteBranches
                      ? "No branches yet"
                      : "Remote branch"
                }
              />
            </SelectTrigger>
            <SelectContent position="popper" align="end" className="rounded-xl">
              {remoteInspection?.branches.map((branch) => (
                <SelectItem key={branch} value={branch}>
                  {branch}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );

  const remoteEditorActions = (
    <>
      <Hint content={originalRemoteName ? "Save changes" : "Add remote"}>
        <button
          type="button"
          aria-label={originalRemoteName ? "Save changes" : "Add remote"}
          className="flex size-6 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          onClick={saveRemote}
          disabled={!canSaveRemote}
        >
          <SaveIcon className="size-3.5" />
        </button>
      </Hint>
      <Hint content="Cancel">
        <button
          type="button"
          aria-label="Cancel"
          className="flex size-6 shrink-0 items-center justify-center border-muted-foreground/10 border-t text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          onClick={cancelRemoteEdit}
          disabled={isWorking}
        >
          <XIcon className="size-3.5" />
        </button>
      </Hint>
    </>
  );

  const remoteList = (
    <RemoteList
      remotes={draftRemotes}
      initialSetup={!hasRepository}
      isWorking={isWorking}
      isLoading={isLoadingRemotes}
      onEdit={showRemoteForm}
      onDelete={deleteRemoteDraft}
      onRestore={restoreRemoteDraft}
      selectedRemoteIds={selectedRemoteIds}
      onSelectionChange={setSelectedRemoteIds}
      onAdd={() => showRemoteForm()}
      onCreateGithub={openGithubNewRepository}
      editorTarget={remoteEditorTarget}
      editor={remoteEditorContent}
      editorActions={remoteEditorActions}
    />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[480px]"
        data-testid="git-setup-dialog"
      >
        <DialogHeader className="space-y-3">
          <DialogIconHeader closeDisabled={isWorking}>
            <GitBranchIcon />
          </DialogIconHeader>
          <DialogTitle>
            {hasRepository ? "Git remote configuration" : "Set up Git"}
          </DialogTitle>
        </DialogHeader>

        {hasRepository ? (
          <div className="app-scrollbar min-h-0 min-w-0 space-y-4 overflow-y-auto pt-3 pr-1">
            {remoteList}
            <RemoteActionSelector
              value={remoteAction}
              onChange={setRemoteAction}
              applyCount={effectiveApplyRemotes.length}
              discardCount={selectedPendingCount}
              canApply={canApply}
              canDiscard={canDiscard}
              commands={remoteActionCommands}
              showGitCommand={showGitCommand}
              onShowGitCommandChange={onShowGitCommandChange}
            />
          </div>
        ) : (
          <div className="app-scrollbar min-h-0 min-w-0 overflow-y-auto pr-1">
            <div className="space-y-1.5 border-sidebar-border border-b pb-4">
              <button
                type="button"
                role="checkbox"
                aria-checked={includeGitignore}
                className="flex w-full items-center gap-2 py-2 text-left font-medium text-sm"
                onClick={() =>
                  setIncludeGitignore((current) => {
                    if (!current && !gitignoreContent) {
                      setGitignoreContent(DEFAULT_GITIGNORE);
                    }
                    return !current;
                  })
                }
                disabled={isWorking}
              >
                <CheckboxIndicator checked={includeGitignore} />
                <span>Create .gitignore</span>
              </button>
              {includeGitignore ? (
                <Textarea
                  aria-label=".gitignore content"
                  value={gitignoreContent}
                  onChange={(event) => setGitignoreContent(event.target.value)}
                  className="field-sizing-fixed h-56 min-h-32 resize-y rounded-xl bg-background font-mono text-xs leading-relaxed dark:bg-muted"
                  disabled={isWorking}
                />
              ) : null}
            </div>
            {remoteList}
            <div className="space-y-1.5 border-sidebar-border border-t pt-4">
              <div className="font-semibold text-foreground text-sm">
                Action
              </div>
              <div className="flex items-center justify-between rounded-xl border border-border/70 bg-background py-2 pr-3 pl-2 text-sm dark:bg-muted">
                <span className="inline-flex items-center gap-2">
                  <GitBranchIcon className="size-3.5 text-muted-foreground" />
                  <span>Initialize repository</span>
                </span>
                <CheckIcon className="size-4 text-foreground" />
              </div>
              <GitCommandDisclosure
                commands={initialSetupCommands}
                expanded={showGitCommand}
                onExpandedChange={onShowGitCommandChange}
              />
            </div>
          </div>
        )}

        {hasRepository ? (
          <DialogFooter>
            <Button
              type="button"
              className="rounded-lg"
              onClick={() => void continueRemoteAction()}
              disabled={!canContinue}
            >
              {isWorking ? "Applying..." : "Continue"}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <Button
              type="button"
              className="rounded-lg"
              onClick={() => void completeInitialSetup()}
              disabled={!canInitialize}
            >
              {isWorking ? "Initializing..." : "Initialize"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RemoteList({
  remotes,
  initialSetup,
  isWorking,
  isLoading,
  onEdit,
  onDelete,
  onRestore,
  selectedRemoteIds,
  onSelectionChange,
  onAdd,
  onCreateGithub,
  editorTarget,
  editor,
  editorActions,
}: {
  remotes: DraftRemoteEntry[];
  initialSetup: boolean;
  isWorking: boolean;
  isLoading: boolean;
  onEdit: (remote: DraftRemoteEntry) => void;
  onDelete: (remote: DraftRemoteEntry) => void;
  onRestore: (remote: DraftRemoteEntry) => void;
  selectedRemoteIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onAdd: () => void;
  onCreateGithub: () => Promise<void>;
  editorTarget: RemoteEditorTarget;
  editor: ReactNode;
  editorActions: ReactNode;
}) {
  const configuredRemotes = remotes.filter((remote) => !remote.changed);
  const modifiedRemotes = remotes.filter((remote) => remote.changed);
  const orderedRemotes = [...configuredRemotes, ...modifiedRemotes];
  const showConfiguredHeading =
    configuredRemotes.length > 0 || modifiedRemotes.length === 0;
  const allSelected =
    modifiedRemotes.length > 0 &&
    selectedRemoteIds.length === modifiedRemotes.length;
  const toggleAll = () => {
    onSelectionChange(
      allSelected ? [] : modifiedRemotes.map((remote) => remote.draftId),
    );
  };

  return (
    <div className="min-w-0 space-y-1.5">
      {!initialSetup && showConfiguredHeading ? (
        <div className="font-semibold text-foreground text-sm">
          {configuredRemotes.length === 0 && editorTarget?.kind === "new"
            ? "New Remote"
            : "Configured Remote"}
        </div>
      ) : null}
      <div
        className={
          initialSetup
            ? "-ml-1 overflow-visible pl-1"
            : "-ml-1 max-h-[calc(100vh-23rem)] overflow-y-auto pl-1"
        }
      >
        {isLoading ? (
          <div className="flex items-center gap-2 py-4 text-muted-foreground text-xs">
            <Loader2Icon className="size-3.5 animate-spin" />
            Loading remotes...
          </div>
        ) : (
          orderedRemotes.map((remote, index) => {
            const isEditing =
              editorTarget?.kind === "existing" &&
              editorTarget.id === remote.draftId;
            const isSelected = selectedRemoteIds.includes(remote.draftId);
            const deleteLabel = remote.deleted
              ? `Undo delete remote ${remote.name}`
              : `${initialSetup ? "Remove" : "Delete"} remote ${remote.name}`;
            const isFirstModified =
              remote.changed &&
              (index === 0 || !orderedRemotes[index - 1]?.changed);
            return (
              <Fragment key={remote.draftId}>
                {isFirstModified ? (
                  <>
                    <div
                      className={`flex items-center justify-between ${
                        configuredRemotes.length > 0 ? "mt-4" : ""
                      }`}
                    >
                      <div className="font-semibold text-foreground text-sm">
                        Modified Remote
                      </div>
                      <div className="text-muted-foreground text-xs">
                        {selectedRemoteIds.length}/{modifiedRemotes.length}{" "}
                        selected
                      </div>
                    </div>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 border-sidebar-border border-b py-2 text-left text-sm transition-colors"
                      onClick={toggleAll}
                    >
                      <CheckboxIndicator checked={allSelected} />
                      <span className="min-w-0 flex-1 truncate">
                        Select All
                      </span>
                    </button>
                  </>
                ) : null}
                <div
                  className={
                    initialSetup
                      ? "py-3"
                      : "border-sidebar-border border-b py-3"
                  }
                  data-testid={`git-remote-row-${remote.name}`}
                  data-pending-change={remote.changed ? "true" : undefined}
                  data-pending-delete={remote.deleted ? "true" : undefined}
                >
                  <div className="flex items-start gap-3">
                    <RemoteRowActionRail
                      actionLabel={
                        isEditing
                          ? `Edit remote ${remote.name} actions`
                          : `Remote ${remote.name} actions`
                      }
                      checkboxLabel={
                        remote.changed
                          ? `Select remote ${remote.name}`
                          : undefined
                      }
                      selected={isSelected}
                      onSelectedChange={() =>
                        onSelectionChange(
                          isSelected
                            ? selectedRemoteIds.filter(
                                (id) => id !== remote.draftId,
                              )
                            : [...selectedRemoteIds, remote.draftId],
                        )
                      }
                      showCheckbox={remote.changed && !isEditing}
                    >
                      {isEditing ? (
                        editorActions
                      ) : (
                        <>
                          <Hint content={`Edit remote ${remote.name}`}>
                            <button
                              type="button"
                              aria-label={`Edit remote ${remote.name}`}
                              className="flex size-6 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground"
                              disabled={isWorking}
                              onClick={() => onEdit(remote)}
                            >
                              <PencilIcon className="size-3.5" />
                            </button>
                          </Hint>
                          <Hint content={deleteLabel}>
                            <button
                              type="button"
                              aria-label={deleteLabel}
                              className={`flex size-6 shrink-0 items-center justify-center border-muted-foreground/10 border-t transition-colors hover:bg-orange-500/15 hover:text-orange-400 ${
                                remote.deleted
                                  ? "text-orange-400"
                                  : "text-muted-foreground"
                              }`}
                              disabled={isWorking}
                              onClick={() =>
                                remote.deleted
                                  ? onRestore(remote)
                                  : onDelete(remote)
                              }
                            >
                              {remote.deleted ? (
                                <RotateCcwIcon className="size-3.5" />
                              ) : (
                                <Trash2Icon className="size-3.5" />
                              )}
                            </button>
                          </Hint>
                        </>
                      )}
                    </RemoteRowActionRail>
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        editor
                      ) : (
                        <div
                          className={`min-w-0 flex-1 space-y-2 ${
                            remote.deleted
                              ? "line-through decoration-2 decoration-orange-400"
                              : ""
                          }`}
                        >
                          <div className="flex min-w-0 items-baseline gap-1.5 text-sm">
                            <span className="shrink-0 font-semibold text-foreground">
                              Name:
                            </span>
                            <span
                              className={
                                remote.changed
                                  ? "truncate text-orange-400"
                                  : "truncate text-foreground"
                              }
                            >
                              {remote.name}
                            </span>
                          </div>
                          <div className="flex min-w-0 items-start gap-1.5 text-sm">
                            <span className="shrink-0 font-semibold text-foreground">
                              URL:
                            </span>
                            <Hint content={remote.url}>
                              <span className="min-w-0 break-all font-mono text-muted-foreground text-xs leading-relaxed">
                                {remote.url}
                              </span>
                            </Hint>
                          </div>
                          <div className="flex min-w-0 items-center gap-2">
                            <BranchBadge
                              icon={LaptopIcon}
                              label="Local branch"
                              value={remote.local_branch ?? "Not configured"}
                            />
                            <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            <BranchBadge
                              icon={CloudIcon}
                              label="Remote branch"
                              value={remote.remote_branch ?? "Not configured"}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </Fragment>
            );
          })
        )}
        {editorTarget?.kind === "new" ? (
          <div
            className="flex items-start gap-3 py-3"
            data-testid="git-remote-new-row"
          >
            <RemoteRowActionRail actionLabel="New remote actions">
              {editorActions}
            </RemoteRowActionRail>
            <div className="min-w-0 flex-1">{editor}</div>
          </div>
        ) : initialSetup && remotes.length > 0 ? null : (
          <button
            type="button"
            className="flex w-full items-center gap-2 py-3 text-left font-medium text-sm transition-colors hover:text-foreground disabled:opacity-50"
            onClick={onAdd}
            disabled={isLoading || isWorking || editorTarget !== null}
          >
            <PlusIcon className="size-4 text-muted-foreground" />
            {initialSetup ? "Add remote" : "New remote"}
          </button>
        )}
        <GithubNewRepositoryButton onClick={onCreateGithub} />
      </div>
    </div>
  );
}

function RemoteRowActionRail({
  actionLabel,
  checkboxLabel,
  selected = false,
  onSelectedChange,
  showCheckbox = false,
  children,
}: {
  actionLabel?: string;
  checkboxLabel?: string;
  selected?: boolean;
  onSelectedChange?: () => void;
  showCheckbox?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex w-6 shrink-0 flex-col items-center gap-2">
      {showCheckbox ? (
        <button
          type="button"
          aria-label={checkboxLabel}
          aria-pressed={selected}
          className="mt-0.5"
          onClick={onSelectedChange}
        >
          <CheckboxIndicator checked={selected} />
        </button>
      ) : null}
      {children ? (
        <div
          role="group"
          aria-label={actionLabel}
          className="w-6 shrink-0 overflow-hidden rounded-md bg-muted-foreground/10"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

function RemoteActionSelector({
  value,
  onChange,
  applyCount,
  discardCount,
  canApply,
  canDiscard,
  commands,
  showGitCommand,
  onShowGitCommandChange,
}: {
  value: RemoteAction;
  onChange: (value: RemoteAction) => void;
  applyCount: number;
  discardCount: number;
  canApply: boolean;
  canDiscard: boolean;
  commands: string[];
  showGitCommand: boolean;
  onShowGitCommandChange: (expanded: boolean) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="font-semibold text-foreground text-sm">Action</div>
      <div className="overflow-hidden rounded-xl border border-border/70 bg-background dark:bg-muted">
        <button
          type="button"
          className="flex w-full items-center justify-between border-sidebar-border border-b py-2 pr-3 pl-2 text-left text-sm transition-colors hover:bg-muted/35 disabled:cursor-not-allowed disabled:opacity-40"
          onClick={() => onChange("apply")}
          disabled={!canApply}
        >
          <span className="inline-flex items-center gap-2">
            <SaveIcon className="size-3.5 text-muted-foreground" />
            <span>Apply Selected ({applyCount})</span>
          </span>
          {value === "apply" ? (
            <CheckIcon className="size-4 text-foreground" />
          ) : null}
        </button>
        <button
          type="button"
          className="flex w-full items-center justify-between py-2 pr-3 pl-2 text-left text-sm transition-colors hover:bg-muted/35 disabled:cursor-not-allowed disabled:opacity-40"
          onClick={() => onChange("discard")}
          disabled={!canDiscard}
        >
          <span className="inline-flex items-center gap-2">
            <RotateCcwIcon className="size-3.5 text-muted-foreground" />
            <span>Discard Selected ({discardCount})</span>
          </span>
          {value === "discard" ? (
            <CheckIcon className="size-4 text-foreground" />
          ) : null}
        </button>
      </div>
      <GitCommandDisclosure
        commands={commands}
        expanded={showGitCommand}
        onExpandedChange={onShowGitCommandChange}
      />
    </div>
  );
}

function GithubNewRepositoryButton({
  onClick,
}: {
  onClick: () => Promise<void>;
}) {
  return (
    <button
      type="button"
      className="mt-1 flex w-full items-center gap-2 rounded-xl border border-border/70 bg-background px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/35 dark:bg-muted"
      onClick={() => void onClick()}
    >
      <GithubIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 font-medium">
        Create a new repository on GitHub
      </span>
      <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

function BranchBadge({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof LaptopIcon;
  label: string;
  value: string;
}) {
  return (
    <Hint content={label}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate rounded-md bg-muted-foreground/10 px-2 py-1 font-mono text-muted-foreground text-xs">
          {value}
        </span>
      </div>
    </Hint>
  );
}
