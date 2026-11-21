import { PRODUCT_NAME } from "../../branding";
import { toast } from "sonner";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@/lib/desktop/core";
import { homeDir, join } from "@/lib/desktop/path";
import { open } from "@/lib/desktop/dialog";
import { exists, mkdir, stat, writeTextFile } from "@/lib/desktop/fs";
import { isDesktop } from "@/lib/desktop/bridge";
import { getCurrentWebview } from "@/lib/desktop/webview";
import {
  CircleHelpIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GlassesIcon,
  Loader2Icon,
  PenLineIcon,
  PlusIcon,
} from "lucide-react";
import { ActionSelector } from "@/components/workspace/action-selector";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { CheckboxIndicator } from "@/components/ui/checkbox";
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
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useDocumentStore } from "@/stores/document-store";
import {
  type NewProjectMode,
  useNewProjectDialogStore,
} from "@/stores/new-project-dialog-store";
import { useProjectStore } from "@/stores/project-store";
import { projectKey, type ProjectRole } from "../../project-role";

const CLONE_COMMAND_PLACEHOLDER = "git clone https://git@git.overleaf.com/....";
const REPOSITORY_PLACEHOLDER = "https://github.com/owner/repository.git";
// \\mbox{} gives the empty document a page, so its first compile succeeds.
const BLANK_DOCUMENT = `\\documentclass[12pt]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}

\\begin{document}

\\mbox{} % Start writing here.

\\end{document}
`;
const FIELD_CLASS =
  "rounded-lg bg-background shadow-none focus-visible:border-ring focus-visible:shadow-none focus-visible:ring-0 dark:bg-muted";
const LABEL_CLASS = "font-semibold text-foreground text-sm";

const MODES = [
  { value: "folder", label: "Open Folder", shortLabel: "Folder" },
  { value: "overleaf", label: "Import from Overleaf", shortLabel: "Overleaf" },
  { value: "git", label: "Clone with Git", shortLabel: "Git" },
  { value: "blank", label: "Blank Document", shortLabel: "Blank" },
] as const satisfies readonly {
  value: NewProjectMode;
  label: string;
  shortLabel: string;
}[];

const ROLES = [
  {
    value: "author",
    label: "Author",
    description: "Write and revise your paper",
    icon: PenLineIcon,
  },
  {
    value: "reviewer",
    label: "Reviewer",
    description: "Guided conference paper review",
    icon: GlassesIcon,
  },
] as const;

function baseName(path: string) {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[/\\]/)
      .pop() || path
  );
}

function defaultProjectName(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `New Project ${year}${month}${day}`;
}

function overleafProjectName(cloneCommand: string): string | null {
  const parts = cloneCommand.trim().split(/\s+/);
  if (parts.length !== 3 || parts[0] !== "git" || parts[1] !== "clone") {
    return null;
  }

  try {
    const cloneUrl = new URL(parts[2]);
    if (
      cloneUrl.protocol !== "https:" ||
      cloneUrl.hostname !== "git.overleaf.com" ||
      (cloneUrl.username && cloneUrl.username !== "git") ||
      cloneUrl.password ||
      cloneUrl.search ||
      cloneUrl.hash
    ) {
      return null;
    }

    const encodedName = cloneUrl.pathname.replace(/\/+$/, "").split("/").pop();
    if (!encodedName) return null;
    const name = decodeURIComponent(encodedName).replace(/\.git$/, "");
    return /^[A-Za-z0-9._-]+$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

/** The repository's own name, from a URL or a whole `git clone <url>` command. */
function gitRepositoryName(repository: string): string {
  const parts = repository.trim().split(/\s+/);
  const url =
    parts.length === 3 && parts[0] === "git" && parts[1] === "clone"
      ? parts[2]
      : parts.length === 1
        ? parts[0]
        : "";
  const name = url
    .replace(/[\\/]+$/, "")
    .split(/[/\\:]/)
    .pop()
    ?.replace(/\.git$/, "");
  return name && isValidFolderName(name) ? name : "";
}

/** A created project's name is also its folder name. */
function isValidFolderName(value: string) {
  const name = value.trim();
  return Boolean(name && name !== "." && name !== ".." && !/[\\/]/.test(name));
}

function displayTargetPath(localPath: string, name: string) {
  const base = localPath.trim().replace(/[\\/]+$/, "");
  if (!base || !name) return "";
  const separator = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  return `${base}${separator}${name}`;
}

function formatError(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  return "The project could not be opened.";
}

export function NewProjectDialog() {
  const isOpen = useNewProjectDialogStore((state) => state.open);
  const request = useNewProjectDialogStore((state) => state.request);
  const close = useNewProjectDialogStore((state) => state.close);
  const busy = useNewProjectDialogStore((state) => state.busy);
  const setBusy = (next: boolean) =>
    useNewProjectDialogStore.setState({ busy: next });

  const [mode, setMode] = useState<NewProjectMode>("folder");
  const [role, setRole] = useState<ProjectRole>("author");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [isResolvingPath, setIsResolvingPath] = useState(false);
  const [cloneCommand, setCloneCommand] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [isDetectingToken, setIsDetectingToken] = useState(false);
  const [detectedToken, setDetectedToken] = useState(false);
  const [initializeGit, setInitializeGit] = useState(true);
  const [repository, setRepository] = useState("");
  const [isDragOver, setIsDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recentProjects = useProjectStore((state) => state.recentProjects);

  // Every request starts from a clean form.
  useEffect(() => {
    if (request === 0) return;
    const { mode: nextMode, folder: nextFolder } =
      useNewProjectDialogStore.getState();
    setMode(nextMode);
    setRole("author");
    setName("");
    setNameEdited(false);
    setFolder(nextFolder);
    setCloneCommand("");
    setAccessToken("");
    setDetectedToken(false);
    setInitializeGit(true);
    setRepository("");
    setIsDragOver(false);
    setError(null);

    let cancelled = false;
    setIsResolvingPath(true);
    void (async () => {
      try {
        const last = useProjectStore.getState().lastProjectFolder;
        const resolved =
          last ?? (await join(await homeDir(), "Documents", PRODUCT_NAME));
        if (!cancelled)
          setLocalPath(typeof resolved === "string" ? resolved : "");
      } catch (pathError) {
        console.warn("Failed to resolve the default project path:", pathError);
        if (!cancelled) setLocalPath("");
      } finally {
        if (!cancelled) setIsResolvingPath(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [request]);

  // Look for a saved Overleaf token the first time that mode is shown.
  const tokenRequestRef = useRef(0);
  useEffect(() => {
    if (!isOpen || mode !== "overleaf" || tokenRequestRef.current === request)
      return;
    tokenRequestRef.current = request;
    let cancelled = false;
    setIsDetectingToken(true);
    invoke<string | null>("git_overleaf_token_detect")
      .then((token) => {
        if (cancelled || !token) return;
        setAccessToken((current) => current || token);
        setDetectedToken(true);
      })
      .catch((tokenError) =>
        console.warn(
          "Failed to detect an existing Overleaf token:",
          tokenError,
        ),
      )
      .finally(() => {
        if (!cancelled) setIsDetectingToken(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, mode, request]);

  const suggestedName = useMemo(() => {
    if (mode === "overleaf") return overleafProjectName(cloneCommand) ?? "";
    if (mode === "git") return gitRepositoryName(repository);
    if (mode !== "folder") return defaultProjectName();
    if (!folder) return "";
    return (
      recentProjects.find(
        (project) =>
          projectKey(project.path, project.role) === projectKey(folder, role),
      )?.name ?? baseName(folder)
    );
  }, [mode, cloneCommand, repository, folder, role, recentProjects]);
  const addedRoles = new Set<ProjectRole>(
    mode === "folder" && folder
      ? recentProjects
          .filter((project) => project.path === folder)
          .map((project) => project.role ?? "author")
      : [],
  );
  const shownName = nameEdited ? name : suggestedName;
  const projectName = shownName.trim();
  const creates = mode !== "folder";
  const validName = creates ? isValidFolderName(projectName) : !!projectName;
  const overleafId = overleafProjectName(cloneCommand);
  const targetPath = displayTargetPath(localPath, validName ? projectName : "");

  const chooseFolder = useCallback(async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Open Project Folder",
    });
    if (typeof selected === "string") {
      setFolder(selected);
      setError(null);
    }
  }, []);

  const chooseLocalPath = useCallback(async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Choose Project Location",
    });
    if (typeof selected === "string") {
      setLocalPath(selected);
      setError(null);
    }
  }, []);

  // A folder dropped on the popup is the project to open.
  useEffect(() => {
    setIsDragOver(false);
    if (!isOpen || busy || !isDesktop()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent(async ({ payload }) => {
        if (cancelled) return;
        if (payload.type !== "drop") {
          setIsDragOver(payload.type !== "leave");
          return;
        }
        setIsDragOver(false);
        const paths = [...new Set(payload.paths)];
        const kinds = await Promise.allSettled(
          paths.map(async (path) => (await stat(path)).isDirectory),
        );
        if (cancelled) return;
        const isFolder = (index: number) => {
          const kind = kinds[index];
          return kind.status === "fulfilled" && kind.value;
        };
        const dropped = paths.find((_, index) => isFolder(index));
        if (!dropped) return;
        setMode("folder");
        setFolder(dropped);
        setError(null);
      })
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch((dropError) =>
        console.warn("Project drop unavailable:", dropError),
      );
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isOpen, busy]);

  const canSubmit =
    validName &&
    !busy &&
    (mode === "folder"
      ? !!folder
      : localPath.trim().length > 0 &&
        !isResolvingPath &&
        (mode === "overleaf"
          ? !!overleafId && accessToken.trim().length > 0
          : mode === "git"
            ? repository.trim().length > 0
            : true));

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const parent = localPath.trim().replace(/[\\/]+$/, "");
    setBusy(true);
    setError(null);
    try {
      let projectPath: string;
      if (mode === "folder") {
        projectPath = folder!;
      } else if (mode === "overleaf") {
        const result = await invoke<{
          projectPath: string;
          credentialWarning: string | null;
        }>("git_overleaf_clone", {
          cloneCommand: cloneCommand.trim(),
          accessToken: accessToken.trim(),
          localName: projectName,
          localPath: parent,
        });
        if (result.credentialWarning)
          toast.warning(result.credentialWarning, { duration: 10000 });
        projectPath = result.projectPath;
      } else if (mode === "blank") {
        projectPath = await join(parent, projectName);
        await mkdir(projectPath, { recursive: true });
        const mainTexPath = await join(projectPath, "main.tex");
        if (await exists(mainTexPath))
          throw new Error("A main.tex file already exists at this location.");
        if (initializeGit)
          await invoke("git_project_init", { projectRoot: projectPath });
        await writeTextFile(mainTexPath, BLANK_DOCUMENT);
      } else {
        // Git's saved credentials are used; an HTTPS remote that rejects them
        // asks for new ones through the shared credentials popup.
        projectPath = await invoke<string>("git_clone", {
          repository: repository.trim(),
          localName: projectName,
          localPath: parent,
        });
      }

      const documents = useDocumentStore.getState();
      // The File menu can start a project while another one is open.
      if (documents.projectRoot && !(await documents.closeProject()))
        throw new Error("The current project could not be paused and saved.");
      if (creates) useProjectStore.getState().setLastProjectFolder(parent);
      useProjectStore
        .getState()
        .addRecentProject(projectPath, role, projectName);
      await documents.openProject(projectPath, role);
      close();
    } catch (submitError) {
      console.error("Failed to start the project:", submitError);
      setError(formatError(submitError));
    } finally {
      setBusy(false);
    }
  };

  const submitOnEnter = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !canSubmit)
      return;
    event.preventDefault();
    void handleSubmit();
  };

  const localPathField = (
    <div className="space-y-2">
      <label htmlFor="new-project-local-path" className={LABEL_CLASS}>
        Local Path
      </label>
      <div className="flex gap-2">
        <Input
          id="new-project-local-path"
          value={localPath}
          onChange={(event) => {
            setLocalPath(event.target.value);
            setError(null);
          }}
          onKeyDown={submitOnEnter}
          placeholder={
            isResolvingPath
              ? "Choosing a default location..."
              : "/path/to/projects"
          }
          className={cn(FIELD_CLASS, "min-w-0 flex-1 font-mono text-xs")}
          disabled={busy}
        />
        <Button
          type="button"
          variant="outline"
          className="shrink-0 gap-1.5 rounded-lg bg-background shadow-none dark:bg-muted"
          onClick={() => void chooseLocalPath()}
          disabled={busy}
        >
          <FolderOpenIcon className="size-3.5" />
          Choose
        </Button>
      </div>
    </div>
  );

  const folderBox = (
    <div
      data-testid="new-project-folder-box"
      className={cn(
        "flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-3 py-4 transition-colors",
        isDragOver
          ? "border-orange-400 bg-orange-400/10"
          : "border-border bg-background dark:bg-muted",
      )}
    >
      {folder ? (
        <span className="max-w-full break-all text-center font-mono text-foreground/80 text-xs">
          {folder}
        </span>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5 rounded-lg shadow-none"
        onClick={() => void chooseFolder()}
        disabled={busy}
      >
        <FolderPlusIcon className="size-3.5" />
        {folder ? "Change" : "Add Folder"}
      </Button>
      {folder ? null : (
        <span className="text-muted-foreground text-xs">or drag and drop</span>
      )}
    </div>
  );

  const nameError =
    creates && projectName && !validName
      ? "Project name cannot contain path separators."
      : null;
  const commandError =
    mode === "overleaf" && cloneCommand.trim() && !overleafId
      ? "Paste an Overleaf command in the form “git clone https://git@git.overleaf.com/PROJECT_ID”."
      : null;
  const shownError = commandError ?? nameError ?? error;
  const submitLabel =
    mode === "folder"
      ? ["Open Project", "Opening..."]
      : mode === "blank"
        ? ["Create Project", "Creating..."]
        : ["Clone Project", "Cloning..."];

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogContent
        className="max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-4 rounded-[20px] bg-muted p-4 shadow-2xl sm:max-w-[420px] dark:bg-background"
        overlayClassName="bg-black/10"
        showCloseButton={false}
        data-testid="new-project-dialog"
        aria-describedby={undefined}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="space-y-3">
          <DialogIconHeader closeDisabled={busy}>
            <PlusIcon />
          </DialogIconHeader>
          <DialogTitle>New Project</DialogTitle>
        </DialogHeader>

        {/* Only this body scrolls in a short window; -m-1 p-1 keeps focus rings unclipped. */}
        <div className="-m-1 min-h-0 space-y-4 overflow-y-auto p-1 [scrollbar-width:none]">
          <div className="space-y-2">
            <label htmlFor="new-project-name" className={LABEL_CLASS}>
              Name
            </label>
            <Input
              id="new-project-name"
              value={shownName}
              onChange={(event) => {
                setName(event.target.value);
                setNameEdited(true);
                setError(null);
              }}
              onKeyDown={submitOnEnter}
              placeholder="Project name"
              className={FIELD_CLASS}
              disabled={busy}
              autoFocus
            />
          </div>

          <ButtonGroup
            aria-label="Project source"
            className="h-9 w-full text-sm [&>button]:h-7 [&>button]:flex-1"
            selection={{
              compactLabel: "Project source",
              value: mode,
              onValueChange: (next) => {
                if (busy) return;
                setMode(next);
                setError(null);
              },
              options: MODES,
            }}
          />

          <div className="space-y-4" data-testid={`new-project-${mode}`}>
            {mode === "folder" && folderBox}

            {mode === "overleaf" && (
              <>
                <div className="space-y-2">
                  <label
                    htmlFor="overleaf-clone-command"
                    className={LABEL_CLASS}
                  >
                    Git Clone Command
                  </label>
                  <Input
                    id="overleaf-clone-command"
                    value={cloneCommand}
                    onChange={(event) => {
                      setCloneCommand(event.target.value);
                      setError(null);
                    }}
                    onKeyDown={submitOnEnter}
                    placeholder={CLONE_COMMAND_PLACEHOLDER}
                    className={cn(FIELD_CLASS, "font-mono text-xs")}
                    disabled={busy}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label
                      htmlFor="overleaf-access-token"
                      className={LABEL_CLASS}
                    >
                      Access Token
                    </label>
                    {detectedToken ? (
                      <span className="text-[11px] text-muted-foreground">
                        Existing token found
                      </span>
                    ) : null}
                  </div>
                  <Input
                    id="overleaf-access-token"
                    type="password"
                    value={accessToken}
                    onChange={(event) => {
                      setAccessToken(event.target.value);
                      setDetectedToken(false);
                      setError(null);
                    }}
                    onKeyDown={submitOnEnter}
                    placeholder={
                      isDetectingToken
                        ? "Checking Git credentials..."
                        : "Paste your Overleaf access token"
                    }
                    className={cn(FIELD_CLASS, "font-mono text-xs")}
                    disabled={busy}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              </>
            )}

            {mode === "git" && (
              <div className="space-y-2">
                <label htmlFor="new-project-repository" className={LABEL_CLASS}>
                  Repository URL
                </label>
                <Input
                  id="new-project-repository"
                  value={repository}
                  onChange={(event) => {
                    setRepository(event.target.value);
                    setError(null);
                  }}
                  onKeyDown={submitOnEnter}
                  placeholder={REPOSITORY_PLACEHOLDER}
                  className={cn(FIELD_CLASS, "font-mono text-xs")}
                  disabled={busy}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>
            )}

            {creates && localPathField}

            {mode === "blank" && (
              <button
                type="button"
                role="checkbox"
                aria-checked={initializeGit}
                onClick={() => setInitializeGit((value) => !value)}
                className="flex items-center gap-2 rounded-md py-1 text-sm"
                disabled={busy}
              >
                <CheckboxIndicator checked={initializeGit} />
                <span>Initialize Git</span>
              </button>
            )}

            {shownError ? (
              <p className="text-destructive text-xs" role="alert">
                {shownError}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-1">
              <span className={LABEL_CLASS}>Role</span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="About project roles"
                    className="size-5 rounded-full text-muted-foreground"
                  >
                    <CircleHelpIcon className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="max-w-64 text-xs">
                  A project keeps its role. Add the same folder again to use the
                  other one.
                </TooltipContent>
              </Tooltip>
            </div>
            <ActionSelector<ProjectRole>
              label="Role"
              value={role}
              onChange={setRole}
              disabled={busy}
              options={ROLES.map((option) => ({
                ...option,
                // The same folder is a separate project in each role.
                accessory: addedRoles.has(option.value) ? (
                  <Badge variant="outline" className="mr-2 shrink-0">
                    Added
                  </Badge>
                ) : undefined,
              }))}
            />
          </div>

          {creates && (
            <p className="min-w-0 text-muted-foreground text-xs">
              The project will be created at{" "}
              <span className="font-mono text-foreground/80 [overflow-wrap:anywhere]">
                {targetPath || "—"}
              </span>
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            className="rounded-lg"
            onClick={() => void handleSubmit()}
            disabled={!canSubmit}
          >
            {busy ? (
              <>
                <Loader2Icon className="size-4 animate-spin" />
                {submitLabel[1]}
              </>
            ) : (
              submitLabel[0]
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
