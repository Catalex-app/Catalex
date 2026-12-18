// Wire types only. Browser harnesses and Electron share these without loading
// Node, the renderer stores or the Rust service into the other process.
export type ProjectPathChange = {
  oldPath: string;
  newPath: string;
  folder: boolean;
};

export type RenameResult = {
  pathChanges: ProjectPathChange[];
  commentWarning?: string | null;
};

export function isProjectPathChange(
  value: unknown,
): value is ProjectPathChange {
  return (
    !!value &&
    typeof value === "object" &&
    Object.keys(value).length === 3 &&
    "oldPath" in value &&
    typeof value.oldPath === "string" &&
    "newPath" in value &&
    typeof value.newPath === "string" &&
    "folder" in value &&
    typeof value.folder === "boolean"
  );
}

export interface SaveResult {
  written: boolean;
  current: string | null;
  commentWarning?: string;
}

export interface PdfFileSource {
  kind: "file";
  id: string;
  url: string;
  byteLength: number;
  fingerprint?: string;
}

export interface CompileDiagnostic {
  severity: "warning" | "error";
  message: string;
  file?: string | null;
  line?: number | null;
  end_line?: number | null;
}

export interface CompileFailure {
  code: "compile_failed" | "cancelled";
  message: string;
  actual_engine: string | null;
  diagnostics: CompileDiagnostic[];
}

// The renderer serializes the diagnostics Channel. Only Main chooses a path.
export type CompileArgs = {
  projectDir: string;
  mainFile: string;
  rootFolder?: string;
  compilationId?: string;
  backend: "latexmk" | "tectonic";
  engine: "pdflatex" | "xelatex" | "lualatex" | null;
  installation: string | null;
  diagnostics: { __channel: number };
};
export type NativeCompileArgs = CompileArgs & { snapshotPath: string };

type Page = { start: number; total: number };
export interface CheckpointTab {
  id: string;
  messages?: unknown[];
  history?: Page;
  checkpointPatch?: Page;
  [key: string]: unknown;
}
export interface ChatCheckpoint {
  version: 1;
  tabs: CheckpointTab[];
  [key: string]: unknown;
}

type Project = { projectRoot: string };
type Tab = Project & { tabId: string };
type Conversation = Tab & { runtimeSessionKey: string };
type Key = { key: string };
type Snapshot = { id: string };
type Path = { path: string };
type Empty = Record<string, never>;
type Command<Args, Result> = { args: Args; result: Result };

export type ProjectContext =
  | { role: "author" }
  | { role: "reviewer"; projectRoot: string; agentProjectRoot: string };

// These are the serialized command arguments and successful replies. Native
// service replies use JSON, while Electron IPC also preserves undefined.
export interface DesktopCommands {
  save_file_if_unchanged: Command<
    Project & { filePath: string; expected: string | null; content: string },
    SaveResult
  >;
  "desktop:fs:writeTextFile": Command<
    Path & { contents: string; options?: { exclusive?: boolean } },
    undefined
  >;
  "desktop:workspace-state:read": Command<
    Key,
    { value: string | null; revision: string | null }
  >;
  "desktop:workspace-state:write": Command<
    Key & { value: string; revision: string | null; base?: string | null },
    string
  >;
  "desktop:workspace-state:migrate": Command<
    Key & { value: string },
    { backupPath: string } | undefined
  >;
  "desktop:workspace-state:remove": Command<Key, undefined>;
  rename_project_path: Command<
    Project & { change: ProjectPathChange },
    RenameResult
  >;

  "desktop:chat:checkpoint-load": Command<Project, ChatCheckpoint | null>;
  "desktop:chat:checkpoint-save": Command<
    Project & { snapshot: ChatCheckpoint },
    undefined
  >;
  "desktop:chat:messages": Command<
    Tab & { start: number; limit: number },
    unknown[]
  >;
  "desktop:chat:append-review": Command<
    Conversation & {
      message: {
        uuid: string;
        subtype: "draft_review_decisions";
        [key: string]: unknown;
      };
    },
    number
  >;
  "desktop:chat:fork": Command<
    Conversation & { messageIndex: number; tab: CheckpointTab },
    CheckpointTab & { sharedSessionId: string; history: Page }
  >;
  "desktop:chat:cancel-fork": Command<
    Tab & { sharedSessionId: string },
    undefined
  >;
  "desktop:chat:prepare-turn": Command<
    Conversation & { cursor: number; retry: boolean },
    Page & {
      messages: unknown[];
      prefixCount: number;
      latestReview: unknown;
      transcript: string;
    }
  >;
  "desktop:chat:sync-shared": Command<
    Conversation & {
      sharedSessionId: string | null;
      pendingQuestion?: unknown;
    },
    { shared_session_id: string; last_modified: number }
  >;

  compile_latex_snapshot: Command<CompileArgs, PdfFileSource>;
  get_compiled_pdf_snapshot: Command<
    { projectDir: string; requestId?: string },
    PdfFileSource | null
  >;
  "desktop:pdf:open": Command<Path, PdfFileSource>;
  "desktop:pdf:release": Command<Snapshot, null>;
  "desktop:pdf:fingerprint": Command<Snapshot, string>;
  "desktop:pdf:export": Command<Snapshot & Path, null>;

  project_session_storage: Command<
    Project,
    { projectId: string; sessionsDir: string }
  >;
  "desktop:project:acquire": Command<Path, string>;
  "desktop:project:release": Command<{ token: string }, null>;
  "desktop:project:context": Command<Empty, ProjectContext>;
  "desktop:reviewer:open": Command<Path, string>;
  "desktop:reviewer:leave": Command<Empty, null>;
  "desktop:window:setCloseHandler": Command<{ enabled: boolean }, null>;
  "desktop:window:cancelClose": Command<Empty, null>;
  "desktop:window:close": Command<Empty, null>;
}

export interface DesktopEvents {
  "workspace-state-changed": Key;
  "project-files-changed": Project & {
    watchId: string;
    paths: string[];
    rescan: boolean;
  };
  "desktop:window:close-requested": undefined;
  [channel: `__channel:${number}`]: CompileDiagnostic[];
}
