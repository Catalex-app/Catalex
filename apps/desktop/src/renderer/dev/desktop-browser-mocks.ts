import type {
  ExtensionList,
  ExtensionManifest,
  ExtensionSettings,
  DraftPreview,
  InstalledExtensionSummary,
} from "@/lib/extensions/custom-types";
import { dispatchMockDefault } from "./strict-mock-dispatcher";
import {
  type CompileFailure,
  isProjectPathChange,
  type RenameResult,
} from "../../shared/ipc-contracts";
import { collectChatMatches } from "../../chat-message-search";
import { remapCommentFiles } from "@/components/workspace/editor/comment-paths";
import {
  minimapDemoName,
  minimapDemoBaseline,
  minimapDemoDiagnostics,
} from "./harnesses/minimap-demo-fixture";
import {
  handoffMessageCount,
  buildCrossProviderTranscript,
} from "../../chat-transcript";
import {
  detectTexEngineFromContent,
  resolveCompileTarget,
  type SynctexSourceMap,
} from "@/lib/latex-compiler";
import {
  applyCommentPatch,
  applyCommentPatches,
  commentPatches,
  type CommentPatch,
  type InlineCommentsByFile,
} from "@/components/workspace/editor/inline-comment-storage";
import { useDocumentStore } from "@/stores/document-store";
import {
  addDemoZoteroPaperAndCollection,
  DEMO_ZOTERO_STORAGE_KEY,
  getDemoZoteroConnected,
  handleDemoZoteroCommand,
  resetDemoZoteroState,
  setDemoZoteroConnected,
} from "./zotero-browser-mock";

export {
  addDemoZoteroPaperAndCollection,
  DEMO_ZOTERO_STORAGE_KEY,
  getDemoZoteroConnected,
  resetDemoZoteroState,
  setDemoZoteroConnected,
};

const demoSynctexMaps = new Map<string, SynctexSourceMap>();
function getDemoSourceMap(projectDir: unknown) {
  const state = useDocumentStore.getState();
  const target = resolveCompileTarget(state.activeFileId, state.files);
  return (
    demoSynctexMaps.get(JSON.stringify([projectDir, target?.targetPath])) ??
    null
  );
}
export function demoSynctexPosition(
  cmd: "synctex_view" | "synctex_edit",
  args: Record<string, unknown>,
  map: SynctexSourceMap | null,
) {
  if (!map) return null;
  if (cmd === "synctex_view") {
    const line = Number(args.line ?? 1);
    const boxes = map.boxes.filter((box) => box.sources.length > 0);
    const distance = (box: (typeof boxes)[number]) =>
      Math.min(...box.sources.map((source) => Math.abs(source.line - line)));
    const box = boxes.reduce<(typeof boxes)[number] | undefined>(
      (best, next) => (!best || distance(next) < distance(best) ? next : best),
      undefined,
    );
    return box ? { page: box.page, x: box.x, y: box.y } : null;
  }
  const boxes = map.boxes.filter(
    (box) => box.page === Number(args.page) && box.sources.length > 0,
  );
  const distance = (box: (typeof boxes)[number]) =>
    Math.abs(box.y - Number(args.y ?? 0));
  const box = boxes.reduce<(typeof boxes)[number] | undefined>(
    (best, next) => (!best || distance(next) < distance(best) ? next : best),
    undefined,
  );
  const source = box?.sources[0];
  return source
    ? { file: map.inputs[source.tag], line: source.line, column: 1 }
    : null;
}

// Browser demos emulate the host API in memory; production persists on disk.
const chatCheckpoints = new Map<string, any>();
function chatCheckpointCommand(cmd: string, args: Record<string, any>) {
  const root = String(args.projectRoot);
  const storageKey = new URLSearchParams(location.search).has(
    "persistChatCheckpoints",
  )
    ? `catalex-browser-checkpoint:${root}`
    : null;
  const cached = chatCheckpoints.get(root);
  const stored =
    !cached && storageKey ? sessionStorage.getItem(storageKey) : null;
  const previous = cached ?? (stored ? JSON.parse(stored) : undefined);
  if (stored) chatCheckpoints.set(root, previous);
  if (cmd === "desktop:chat:checkpoint-load")
    return previous
      ? {
          ...previous,
          tabs: previous.tabs.map((tab: any) => ({
            ...tab,
            messages: [],
            history: { total: tab.messages.length, start: tab.messages.length },
          })),
        }
      : null;
  if (cmd === "desktop:chat:fork") {
    const source = previous?.tabs.find((tab: any) => tab.id === args.tabId);
    if (!source || source.runtimeSessionKey !== args.runtimeSessionKey)
      throw new Error("Conversation changed.");
    const tab = {
      ...structuredClone(args.tab),
      sharedSessionId: `demo-${args.tab.id}`,
      messages: structuredClone(
        source.messages.slice(0, args.messageIndex + 1),
      ),
    };
    previous.tabs.push(tab);
    return {
      ...tab,
      messages: [],
      history: { total: tab.messages.length, start: tab.messages.length },
    };
  }
  if (cmd === "desktop:chat:cancel-fork") {
    previous.tabs = previous.tabs.filter((tab: any) => tab.id !== args.tabId);
    return;
  }
  if (cmd === "desktop:chat:sync-shared") {
    const tab = previous?.tabs.find((tab: any) => tab.id === args.tabId);
    return {
      shared_session_id: tab.sharedSessionId,
      last_modified: tab.lastActivityAt,
    };
  }
  if (cmd === "desktop:chat:prepare-turn") {
    const tab = previous?.tabs.find((tab: any) => tab.id === args.tabId);
    const start = Math.max(
      0,
      Math.floor((tab.messages.length - 200) / 100) * 100,
    );
    return {
      start,
      total: tab.messages.length,
      messages: tab.messages.slice(start),
      prefixCount: handoffMessageCount(tab.messages.slice(0, start)),
      latestReview:
        [...tab.messages]
          .reverse()
          .find(
            (message: any) => message.subtype === "draft_review_decisions",
          ) ?? null,
      transcript: buildCrossProviderTranscript(
        args.retry ? tab.messages.slice(0, -1) : tab.messages,
        args.cursor,
      ),
    };
  }
  if (cmd === "desktop:chat:append-review") {
    const tab = previous?.tabs.find((tab: any) => tab.id === args.tabId);
    if (!tab || tab.runtimeSessionKey !== args.runtimeSessionKey)
      throw new Error("The conversation changed.");
    if (
      !tab.messages.some((message: any) => message.uuid === args.message.uuid)
    )
      tab.messages.push(structuredClone(args.message));
    return tab.messages.length;
  }
  if (cmd === "desktop:chat:search") {
    const messages =
      previous?.tabs.find((tab: any) => tab.id === args.tabId)?.messages ?? [];
    const results = collectChatMatches(args.query);
    const complete = messages.every((message: any, index: number) =>
      results.add(message, index),
    );
    return {
      matches: results.matches,
      total: messages.length,
      truncated: !complete,
    };
  }
  if (cmd === "desktop:chat:messages") {
    const tab = previous?.tabs.find((tab: any) => tab.id === args.tabId);
    if (!tab) throw new Error("Demo chat history was not found.");
    return tab.messages.slice(args.start, args.start + args.limit);
  }
  const snapshot = structuredClone(args.snapshot);
  snapshot.tabs = snapshot.tabs.map((tab: any) => {
    const old = previous?.tabs.find((item: any) => item.id === tab.id);
    if (tab.history) tab.messages = old?.messages ?? [];
    if (tab.checkpointPatch)
      tab.messages = [
        ...(old?.messages ?? []).slice(0, tab.checkpointPatch.start),
        ...tab.messages,
      ];
    delete tab.history;
    delete tab.checkpointPatch;
    return tab;
  });
  chatCheckpoints.set(root, snapshot);
  if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify(snapshot));
}

export function ensureDesktopBrowserMocks() {
  if (typeof window === "undefined") return;
  const win = window as Window & {
    __CATALEX_TYPORA_THEME_FOLDER_MISSING__?: boolean;
    __TAURI_INTERNALS__?: {
      invoke?: (
        cmd: string,
        args?: Record<string, unknown>,
        options?: Record<string, unknown>,
      ) => Promise<unknown>;
      transformCallback?: (
        callback: (...args: unknown[]) => void,
        once?: boolean,
      ) => number;
      unregisterCallback?: (id: number) => void;
      convertFileSrc?: (filePath: string, protocol?: string) => string;
      metadata?: {
        currentWindow?: { label: string };
        currentWebview?: { label: string };
      };
      plugins?: {
        path?: {
          sep?: string;
          delimiter?: string;
        };
      };
    };
    __TAURI_EVENT_PLUGIN_INTERNALS__?: {
      unregisterListener: (event: string, eventId: number) => void;
    };
    __editorDiffHarnessCompileContents?: string[];
  };

  if (!win.__TAURI_EVENT_PLUGIN_INTERNALS__) {
    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => {},
    };
  }

  const existing = win.__TAURI_INTERNALS__ ?? {};
  if (existing.invoke) return;
  let callbackId = 1;
  const callbacks = new Map<number, (...args: unknown[]) => void>();
  const eventListeners = new Map<string, Set<number>>();
  const projectIds = new Map<string, string>();
  const resolvedGitConflicts = new Set<string>();
  let demoGitDirty = true;
  let threeWayGitResolution: Record<string, unknown> | null = null;

  const extensionList: ExtensionList = {
    extensions: [],
    sidebarOrder: { author: [], reviewer: [] },
  };
  const readingTools = [
    { name: "list_papers", description: "Find papers by title or author." },
    { name: "get_notes", description: "Read the notes for a paper." },
    { name: "save_paper", description: "Add a paper to the reading list." },
  ];
  const extensionSettings = new Map<string, ExtensionSettings>();
  function previewExtension(): DraftPreview {
    const installed = extensionList.extensions[0];
    const isUpdate = Boolean(installed);
    const manifest: ExtensionManifest = {
      schemaVersion: 1,
      id: "reading-list",
      name: "Reading List",
      version: isUpdate ? "1.1.0" : "1.0.0",
      description: "Track papers and reading notes.",
      icon: "book-open",
      roles: ["author", "reviewer"],
      sidebar: {
        defaultHeight: 240,
        items: [
          { type: "status", label: "Collection", value: "Research" },
          {
            type: "action",
            label: "Show papers",
            action: { type: "mcp_tool", tool: "list_papers", arguments: {} },
          },
          {
            type: "action",
            label: "Open settings",
            action: { type: "open_settings" },
          },
        ],
      },
      settings: [
        {
          id: "sync",
          label: "Sync reading list",
          type: "boolean",
          default: true,
        },
        {
          id: "collection",
          label: "Collection",
          type: "string",
          default: "Research",
        },
        {
          id: "limit",
          label: "Paper limit",
          type: "number",
          min: 1,
          max: 100,
          default: 20,
        },
        {
          id: "sort",
          label: "Sort by",
          type: "select",
          options: ["Date", "Title"],
          default: "Date",
        },
        { id: "token", label: "API key", type: "secret" },
      ],
      mcp: {
        command: "node",
        args: [`\${extensionDir}/index.js`],
        promptRule: "Use Reading List tools to find saved papers.",
        env: { TOKEN: `\${secret:token}` },
        timeoutSeconds: 30,
      },
    };
    const json = JSON.stringify(manifest, null, 2);
    const old = installed?.manifest;
    const keys =
      extensionSettings.get(manifest.id)?.secretKeysSet.slice().sort() ?? [];
    const declared = new Set(
      manifest.settings.filter((f) => f.type === "secret").map((f) => f.id),
    );
    const previous = old ? JSON.stringify(old, null, 2) : "";
    const patch =
      previous === json
        ? []
        : [
            {
              path: "extension.json",
              change: old ? ("modified" as const) : ("added" as const),
              oldBytes: previous.length,
              newBytes: json.length,
              unifiedDiff:
                "--- a/extension.json\n+++ b/extension.json\n" +
                (old
                  ? '@@ -5 +5 @@\n-  "version": "1.0.0",\n+  "version": "1.1.0",'
                  : "@@ -0,0 +1," +
                    json.split("\n").length +
                    " @@\n+" +
                    json.split("\n").join("\n+")),
            },
          ];
    if (!old)
      patch.push({
        path: "index.js",
        change: "added",
        oldBytes: 0,
        newBytes: 12,
        unifiedDiff: "@@ -0,0 +1 @@\n+// Demo only",
      });
    return {
      manifest,
      isUpdate,
      expectedPreviousRevision: installed?.installRevision ?? null,
      resetsAgentTools: Boolean(
        installed?.enabledTools.length &&
          installed.trustedMcpSignature !== manifest.version,
      ),
      retainedSecretKeys: keys.filter((key) => declared.has(key)),
      removedSecretKeys: keys.filter((key) => !declared.has(key)),
      baselineTampered: false,
      valid: true,
      diagnostics: [],
      digest: manifest.version,
      capabilities: [
        "Stores local settings.",
        "Stores local secrets.",
        "Adds a sidebar panel.",
        "Available in Reviewer projects.",
        "MCP runs local code as the same user, with access to your files and network.",
      ],
      diff: {
        added: old ? 0 : 2,
        modified: old ? patch.length : 0,
        removed: 0,
        unchanged: 2 - patch.length,
        files: patch,
        truncated: false,
      },
    };
  }

  const invokeFallback = async (
    cmd: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> => {
    if (cmd === "print_review_output_native") return window.print();
    const params = new URLSearchParams(window.location.search);
    const latexDemo =
      params.get("debug") === "comment-workspace"
        ? "comment-workspace"
        : params.has("onboarding-demo") &&
            (params.has("project") || params.has("zotero"))
          ? "onboarding-demo"
          : null;
    if (params.get("debug") === "comment-workspace" && params.has("ui-demo")) {
      if (cmd === "open_settings_window") {
        const url = new URL(window.location.href);
        url.search = new URLSearchParams({
          settings: "",
          "onboarding-demo": "",
          welcome: "",
          section: String(args.section ?? "rendering"),
        }).toString();
        window.open(url.href, "catalex-demo-settings");
        return null;
      }
      if (cmd === "git_panel_status")
        return {
          repo_found: true,
          branch: "main",
          upstream_branch: "origin/main",
          ahead: 0,
          behind: 0,
          staged: 0,
          unstaged: demoGitDirty ? 1 : 0,
          untracked: 0,
          conflicted: 0,
          operation: null,
          can_push: false,
        };
      if (cmd === "git_panel_changed_files")
        return demoGitDirty
          ? [
              {
                path: "sample.tex",
                staged: false,
                unstaged: true,
                untracked: false,
                conflicted: false,
              },
            ]
          : [];
      if (cmd === "git_panel_pull_status")
        return { can_pull: false, behind: 0, behind_commits: [] };
      if (cmd === "git_panel_branches")
        return [{ name: "main", is_current: true }];
      if (
        [
          "git_panel_history",
          "git_panel_graph",
          "git_panel_stash_list",
          "git_worktree_file_line_stats",
        ].includes(cmd)
      )
        return [];
      if (cmd === "git_panel_commit_selected") {
        demoGitDirty = false;
        return { success: true, message: "Demo changes committed" };
      }
    }
    if (cmd === "prepare_project_storage") {
      if (typeof args.projectRoot !== "string")
        throw new Error("Missing project root.");
      const id = projectIds.get(args.projectRoot) ?? crypto.randomUUID();
      projectIds.set(args.projectRoot, id);
      return id;
    }
    // Preserve the cache key even when the demo has no usage reading.
    if (cmd === "subscription_usage")
      return {
        provider: args.provider,
        binaryPath: args.binaryPath ?? "",
        usage: null,
        readAt: null,
        refreshing: false,
        stale: false,
        error: false,
        revision: 0,
      };
    if (cmd === "agent_app_instructions")
      return args?.role === "reviewer"
        ? `Demo Reviewer app instructions for ${String(args.provider)}.`
        : `Demo app instructions for ${String(args?.provider)}.\nThe desktop app shows the text each provider gets.`;
    if (cmd === "check_codex_status" || cmd === "check_claude_status") {
      return {
        installed: true,
        authenticated: true,
        missing_git: false,
        binary_path: "/demo/agent",
        version: "demo",
      };
    }
    if (cmd === "list_codex_models")
      return [
        {
          model: "demo",
          display_name: "Demo",
          description: "Browser harness",
          supported_reasoning_efforts: [
            { value: "medium", description: "Medium" },
          ],
          default_reasoning_effort: "medium",
          is_default: true,
        },
      ];
    if (cmd === "list_claude_models")
      return [
        {
          value: "default",
          displayName: "Demo",
          description: "Browser harness",
          supportsEffort: false,
        },
      ];
    if (cmd === "clear_project_comments") {
      const key = `catalex-harness-comments:${args.projectRoot}`;
      const files: InlineCommentsByFile = JSON.parse(
        localStorage.getItem(key) ?? "{}",
      );
      for (const [path, comments] of Object.entries(files))
        files[path] = comments.filter(
          (comment) => Boolean(comment.origin) !== args.agent,
        );
      localStorage.setItem(key, JSON.stringify(files));
      localStorage.removeItem(
        `${key}:${args.agent ? "agent" : "human"}:counter`,
      );
      return null;
    }
    if (cmd === "manage_comment_files") {
      const key = `catalex-harness-comments:${args.projectRoot}`;
      const disconnectedKey = `catalex-harness-disconnected:${args.projectRoot}`;
      const files: InlineCommentsByFile = JSON.parse(
        localStorage.getItem(key) ?? "{}",
      );
      const groups: InlineCommentsByFile = JSON.parse(
        localStorage.getItem(disconnectedKey) ?? "{}",
      );
      const selection = args.selection as {
        path: string;
        disconnected: boolean;
        ids: string[];
      }[];
      if (!selection.length) throw new Error("Select at least one file.");
      if (args.action !== "clear" && args.action !== "relink")
        throw new Error("Unknown comment action.");
      for (const group of selection) {
        const source = group.disconnected ? groups : files;
        const ids = (source[group.path] ?? [])
          .map((comment) => comment.id)
          .sort();
        if (
          !ids.length ||
          JSON.stringify(ids) !== JSON.stringify([...group.ids].sort())
        )
          throw new Error(
            "Comments changed. Refresh your selection and try again.",
          );
      }
      let newPath = "";
      let unplaced = 0;
      if (args.action === "relink") {
        if (selection.length !== 1)
          throw new Error("Select exactly one file to relink.");
        newPath = String(args.target);
        if (newPath.startsWith(`${args.projectRoot}/`))
          newPath = newPath.slice(String(args.projectRoot).length + 1);
        if (
          selection.some(
            (group) => !group.disconnected && group.path === newPath,
          )
        )
          throw new Error("Choose a different file.");
        const file = useDocumentStore
          .getState()
          .files.find((file) => file.relativePath === newPath);
        if (!file)
          throw new Error("Choose an existing file inside this project.");
        if (file.type === "image")
          throw new Error("Choose a text document or a PDF.");
        if (files[newPath]?.length)
          throw new Error(
            "This file already has comments. Choose a file without comments.",
          );
        const sources = JSON.parse(
          localStorage.getItem(
            `catalex-harness-comment-sources:${args.projectRoot}`,
          ) ?? "{}",
        );
        const group = selection[0];
        const source = group.disconnected ? groups : files;
        files[newPath] = source[group.path].map((comment) => {
          const exact =
            comment.anchorRevision &&
            sources[comment.anchorRevision] === file.content;
          if (!exact || comment.positionReset) unplaced++;
          return exact
            ? comment
            : {
                ...comment,
                from: 0,
                to: 0,
                line: 1,
                positionReset: true,
                anchorRevision: undefined,
              };
        });
      }
      let cleared = 0;
      for (const group of selection) {
        const source = group.disconnected ? groups : files;
        const comments = source[group.path];
        if (args.action === "relink") {
          delete source[group.path];
          continue;
        }
        const remaining = comments.filter(
          (comment) =>
            args.author !== "all" &&
            Boolean(comment.origin) !== (args.author === "agent"),
        );
        cleared += comments.length - remaining.length;
        if (remaining.length) source[group.path] = remaining;
        else delete source[group.path];
      }
      if (!args.preview) {
        localStorage.setItem(key, JSON.stringify(files));
        localStorage.setItem(disconnectedKey, JSON.stringify(groups));
        for (const listener of eventListeners.get(
          "catalex-comments-reconnected",
        ) ?? [])
          callbacks.get(listener)?.({
            payload: { projectRoot: args.projectRoot },
          });
      }
      return { newPath, unplaced, cleared };
    }
    if (cmd === "rename_project_path") {
      const { projectRoot, change } = args;
      const state = useDocumentStore.getState();
      if (
        !isProjectPathChange(change) ||
        typeof projectRoot !== "string" ||
        projectRoot !== state.projectRoot
      )
        throw new Error("Invalid project rename request.");
      const { oldPath, newPath, folder } = change;
      // The service rejects traversal and reserved paths before moving anything.
      const validPath = (path: string) =>
        !/[\\:]/.test(path) &&
        path
          .split("/")
          .every((part) => !["", ".", "..", ".git", ".catalex"].includes(part));
      const parent = newPath.split("/").slice(0, -1).join("/");
      const hasFile = (path: string) =>
        state.files.some((file) => file.relativePath === path);
      if (
        !(folder ? state.folders.includes(oldPath) : hasFile(oldPath)) ||
        hasFile(newPath) ||
        state.folders.includes(newPath) ||
        !validPath(oldPath) ||
        !validPath(newPath) ||
        (parent && !state.folders.includes(parent)) ||
        (folder && newPath.startsWith(`${oldPath}/`))
      )
        throw new Error(
          "Rename must stay inside the project and use an unused target path",
        );
      // The document store publishes the new tree only after this single
      // operation has committed the corresponding comment paths.
      const key = `catalex-harness-comments:${projectRoot}`;
      const files = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(
        key,
        JSON.stringify(remapCommentFiles(files, [change])),
      );
      return {
        pathChanges: [change],
        commentWarning: null,
      } satisfies RenameResult;
    }
    if (cmd === "read_project_comments_anchored") {
      const files = JSON.parse(
        localStorage.getItem(`catalex-harness-comments:${args.projectRoot}`) ??
          "{}",
      );
      const sources = JSON.parse(
        localStorage.getItem(
          `catalex-harness-comment-sources:${args.projectRoot}`,
        ) ?? "{}",
      );
      const documents: Record<string, string> = {};
      for (const file of useDocumentStore.getState().files) {
        if (!files[file.relativePath]) continue;
        const text = file.diskContent ?? file.content;
        if (text == null) continue;
        const digest = await crypto.subtle.digest(
          "SHA-1",
          new TextEncoder().encode(text),
        );
        const revision = Array.from(new Uint8Array(digest), (n) =>
          n.toString(16).padStart(2, "0"),
        ).join("");
        sources[revision] = text;
        documents[file.relativePath] = revision;
      }
      return {
        files,
        sources,
        documents,
        counters: ["human", "agent"].map((kind) =>
          Number(
            localStorage.getItem(
              `catalex-harness-comments:${args.projectRoot}:${kind}:counter`,
            ) ?? 0,
          ),
        ),
        ...(args.includeDisconnected
          ? {
              disconnected: JSON.parse(
                localStorage.getItem(
                  `catalex-harness-disconnected:${args.projectRoot}`,
                ) ?? "{}",
              ),
            }
          : {}),
      };
    }
    if (cmd === "update_project_comment_anchors") {
      const patches = args.patches as CommentPatch[];
      const key = `catalex-harness-comments:${args.projectRoot}`;
      const files = applyCommentPatches(
        JSON.parse(localStorage.getItem(key) ?? "{}"),
        patches,
      );
      const sourceKey = `catalex-harness-comment-sources:${args.projectRoot}`;
      const sources = JSON.parse(localStorage.getItem(sourceKey) ?? "{}");
      for (const patch of patches) {
        if (patch.after?.anchorRevision)
          sources[patch.after.anchorRevision] = args.source;
      }
      const used = new Set(
        Object.values(files)
          .flat()
          .map((comment) => comment.anchorRevision),
      );
      for (const revision of Object.keys(sources))
        if (!used.has(revision)) delete sources[revision];
      localStorage.setItem(key, JSON.stringify(files));
      localStorage.setItem(sourceKey, JSON.stringify(sources));
      if (patches.length)
        await invokeFallback("plugin:event|emit", {
          event: "catalex-comments-changed",
          payload: {
            projectRoot: args.projectRoot,
            patch: patches[0],
            patches,
          },
        });
      return { orphanedIds: [] };
    }
    if (cmd === "update_project_comment_anchored") {
      const key = `catalex-harness-comment-sources:${args.projectRoot}`;
      const sources = JSON.parse(localStorage.getItem(key) ?? "{}");
      sources[(args.patch as CommentPatch).after!.anchorRevision!] =
        args.source;
      localStorage.setItem(key, JSON.stringify(sources));
      cmd = "update_project_comment";
    }
    if (cmd === "read_project_comments") {
      return JSON.parse(
        localStorage.getItem(`catalex-harness-comments:${args.projectRoot}`) ??
          "{}",
      );
    }
    if (cmd === "update_project_comment" || cmd === "replay_project_comment") {
      const key = `catalex-harness-comments:${args.projectRoot}`;
      const files: InlineCommentsByFile = JSON.parse(
        localStorage.getItem(key) ?? "{}",
      );
      const patch = args.patch as CommentPatch;
      if (cmd === "replay_project_comment") {
        const current =
          files[patch.filePath]?.find((c) => c.id === patch.id) ?? null;
        if (current && patch.before?.number == null && patch.before)
          patch.before.number = current.number;
        if (current && patch.after?.number == null && patch.after)
          patch.after.number = current.number;
        if (current)
          for (const value of [patch.before, patch.after]) {
            if (value) value.anchorRevision = current.anchorRevision;
          }
        const rangeChange =
          patch.before &&
          patch.after &&
          (patch.before.from !== patch.after.from ||
            patch.before.to !== patch.after.to ||
            JSON.stringify(patch.before.pdf) !==
              JSON.stringify(patch.after.pdf));
        if (current && !rangeChange)
          for (const value of [patch.before, patch.after]) {
            if (value)
              Object.assign(value, {
                from: current.from,
                to: current.to,
                line: current.line,
              });
          }
        if (
          commentPatches(
            { [patch.filePath]: current ? [current] : [] },
            { [patch.filePath]: patch.before ? [patch.before] : [] },
          ).length
        )
          throw new Error("comment_conflict: changed since that action");
      }
      if (!patch.before && patch.after && patch.after.number == null) {
        const counterKey = `${key}:${patch.after.origin ? "agent" : "human"}:counter`;
        const largest = Math.max(
          0,
          ...Object.values(files)
            .flat()
            .filter((comment) => !!comment.origin === !!patch.after?.origin)
            .map((comment) => comment.number ?? 0),
        );
        const number =
          Math.max(largest, Number(localStorage.getItem(counterKey) ?? 0)) + 1;
        patch.after = { ...patch.after, number };
        localStorage.setItem(counterKey, String(number));
      }
      localStorage.setItem(
        key,
        JSON.stringify(applyCommentPatch(files, patch)),
      );
      await invokeFallback("plugin:event|emit", {
        event: "catalex-comments-changed",
        payload: {
          projectRoot: args.projectRoot,
          patch,
          historyReplay: cmd === "replay_project_comment",
        },
      });
      return patch;
    }
    const defaultTyporaThemeDirectory = "/tmp/typora-config/Typora/themes";
    if (cmd === "plugin:path|resolve_directory" && args.directory === 3) {
      return "/tmp/typora-config";
    }
    if (cmd === "plugin:path|join")
      return (args.paths as string[]).join("/").replace(/\/+/g, "/");
    if (cmd === "plugin:fs|exists") {
      const { projectRoot, files, folders } = useDocumentStore.getState();
      return (
        files.some((file) => file.absolutePath === args.path) ||
        folders.some((folder) => `${projectRoot}/${folder}` === args.path) ||
        (!win.__CATALEX_TYPORA_THEME_FOLDER_MISSING__ &&
          args.path === defaultTyporaThemeDirectory)
      );
    }
    if (cmd === "plugin:fs|stat") {
      const { projectRoot, files, folders } = useDocumentStore.getState();
      const file = files.find((entry) => entry.absolutePath === args.path);
      const isDirectory =
        args.path === projectRoot ||
        folders.some((folder) => `${projectRoot}/${folder}` === args.path);
      if (!file && !isDirectory)
        throw new Error("Browser fixture path not found.");
      return {
        isDirectory,
        isFile: !!file,
        isSymlink: false,
        size:
          file?.fileSize ??
          new TextEncoder().encode(file?.content ?? "").byteLength,
        mtime: file?.diskModifiedAt ?? null,
      };
    }
    if (cmd === "plugin:dialog|open") {
      if (
        (args.options as { title?: string })?.title ===
        "Select extension folder"
      )
        return "/tmp/reading-list";
      if (
        (args.options as { title?: string })?.title ===
        "Choose an empty folder for the starter extension"
      )
        return "/tmp/starter";
      return "/tmp/typora-themes";
    }
    if (
      cmd === "plugin:fs|read_dir" &&
      (args.path === "/tmp/typora-themes" ||
        args.path === defaultTyporaThemeDirectory)
    ) {
      return [
        {
          name: "Academic.css",
          isFile: true,
          isDirectory: false,
          isSymlink: false,
        },
        {
          name: "academic",
          isFile: false,
          isDirectory: true,
          isSymlink: false,
        },
      ];
    }
    if (
      cmd === "plugin:fs|read_text_file" &&
      (args.path === "/tmp/typora-themes/Academic.css" ||
        args.path === `${defaultTyporaThemeDirectory}/Academic.css`)
    ) {
      return Array.from(
        new TextEncoder().encode(`
          :root { --bg-color: #f8fafc; --text-color: #172554; }
          #write h1 { color: rgb(35, 99, 235); }
          @font-face { font-family: "Academic"; src: url("./academic/font.woff2"); }
        `),
      );
    }
    if (cmd === "plugin:fs|read_text_file") {
      const file = useDocumentStore
        .getState()
        .files.find((file) => file.absolutePath === args.path);
      if (file?.content === undefined)
        throw new Error("Browser fixture file not found.");
      return Array.from(new TextEncoder().encode(file.content));
    }
    // Generic demos keep their files in the document store. Repository-backed
    // harnesses override this command to exercise real conditional writes.
    if (cmd === "save_file_if_unchanged")
      return { written: true, current: args.content };
    if (cmd === "git_head_file_content") {
      if (
        args.filePath === minimapDemoName &&
        new URLSearchParams(location.search).get("debug") ===
          "comment-workspace"
      ) {
        return {
          repo_found: true,
          head_content: minimapDemoBaseline,
          ignored: false,
        };
      }
      const gitHeadMode = new URLSearchParams(window.location.search).get(
        "gitHead",
      );
      if (gitHeadMode === "ignored") {
        return { repo_found: true, head_content: null, ignored: true };
      }
      if (gitHeadMode === "untracked" || gitHeadMode === "unavailable") {
        return {
          repo_found: true,
          head_content: null,
          ignored: false,
          unavailable: gitHeadMode === "unavailable",
        };
      }
      return { repo_found: false, head_content: null, ignored: false };
    }
    if (cmd === "git_conflict_file_content") {
      const filePath = String(args.filePath ?? "");
      const params = new URLSearchParams(window.location.search);
      if (
        params.get("debug") === "comment-workspace" &&
        (params.has("markers") || params.has("merge")) &&
        !params.has("proposal") &&
        filePath === "sample.tex" &&
        !resolvedGitConflicts.has(filePath)
      ) {
        const current =
          useDocumentStore
            .getState()
            .files.find((file) => file.relativePath === filePath)?.content ??
          "";
        return {
          conflicted: true,
          current_content: current,
          incoming_content: current
            .replace(
              "Your abstract here. This demonstration paper explores",
              "The incoming revision examines",
            )
            .replace(
              "\\subsection{Research questions}",
              "\\subsection{Research questions}\nThe incoming branch adds a comparison across three data budgets.\n",
            )
            .replace(
              "The text beneath the pointer should remain a useful visual reference.",
              "The incoming branch removes this preview exercise.",
            ),
        };
      }
      const conflictMode = new URLSearchParams(window.location.search).get(
        "gitConflict",
      );
      if (conflictMode === null || resolvedGitConflicts.has(filePath)) {
        return {
          conflicted: false,
          current_content: null,
          incoming_content: null,
        };
      }
      if (conflictMode === "three-way") {
        const prefix =
          "% Preserved project title\n\\documentclass{article}\n\\begin{document}\n";
        const between = "Independent context stays intact.\n";
        const ending = "Incoming compatible conclusion.\n\\end{document}\n";
        return {
          conflicted: true,
          version: "git-three-way-v1",
          ancestor_content: `${prefix}Samples: 10\n${between}Method: manual\n${ending}`,
          current_content: `${prefix}Samples: 20\n${between}Method: reviewed\n${ending}`,
          incoming_content: `${prefix}Samples: 15\n${between}Method: automated\n${ending}`,
          conflict_contents: [
            { kind: "resolved", content: prefix },
            {
              kind: "conflict",
              ancestor: "Samples: 10\n",
              current: "Samples: 20\n",
              agent: "Samples: 15\n",
            },
            { kind: "resolved", content: between },
            {
              kind: "conflict",
              ancestor: "Method: manual\n",
              current: "Method: reviewed\n",
              agent: "Method: automated\n",
            },
            { kind: "resolved", content: ending },
          ],
        };
      }
      if (conflictMode === "multi") {
        return {
          conflicted: true,
          current_content: `% Conflict harness
\\documentclass{article}
\\begin{document}
\\section{Introduction}
First choice from current
Text between conflicts
Second choice from current
\\end{document}
`,
          incoming_content: `% Conflict harness
\\documentclass{article}
\\begin{document}
\\section{Introduction}
First choice from incoming
Text between conflicts
Second choice from incoming
\\end{document}
`,
        };
      }
      return {
        conflicted: true,
        current_content: `% Conflict harness
\\documentclass{article}
\\begin{document}
\\section{Introduction}
Making some issues
\\end{document}
`,
        incoming_content: `% Conflict harness
\\documentclass{article}
\\begin{document}
\\section{Introduction}
Making some problems
\\end{document}
`,
      };
    }
    if (cmd === "demo_git_three_way_resolution") return threeWayGitResolution;
    if (cmd === "git_panel_resolve_conflict") {
      if (
        new URLSearchParams(window.location.search).get("gitConflict") ===
        "three-way"
      ) {
        if (
          args.expectedVersion !== "git-three-way-v1" ||
          typeof args.content !== "string"
        )
          return {
            success: false,
            message: "Expected version-bound result content",
          };
        threeWayGitResolution = { ...args };
      }
      resolvedGitConflicts.add(String(args.filePath ?? ""));
      return { success: true, message: "Conflict resolved" };
    }
    if (cmd === "git_panel_reopen_conflict") {
      resolvedGitConflicts.delete(String(args.filePath ?? ""));
      return { success: true, message: "Conflict reopened" };
    }
    // The browser demo has no native SyncTeX process; use its compiled map.
    if ((cmd === "synctex_view" || cmd === "synctex_edit") && latexDemo)
      return demoSynctexPosition(cmd, args, getDemoSourceMap(args.projectDir));
    if (cmd === "get_synctex_source_map" && latexDemo)
      return getDemoSourceMap(args.projectDir);
    if (cmd === "compile_latex_snapshot" && latexDemo) {
      const file = useDocumentStore
        .getState()
        .files.find((file) => file.relativePath === args.mainFile);
      if (!file) throw new Error("Demo LaTeX file not found.");
      if (file.relativePath === minimapDemoName) {
        (
          args.diagnostics as { onmessage: (value: unknown[]) => void }
        )?.onmessage(minimapDemoDiagnostics);
        throw new Error(
          "Intentional demo errors: use the minimap to explore separated and grouped markers.",
        );
      }
      const response = await fetch("/__demo/compile", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Catalex-Demo": latexDemo,
        },
        body: JSON.stringify({
          source: file.content,
          engine:
            args.engine ??
            detectTexEngineFromContent(file.content ?? "") ??
            "pdflatex",
          file: file.relativePath,
        }),
      });
      if (!response.ok) throw new Error(await response.text());
      (
        args.diagnostics as
          | { onmessage: (value: unknown[]) => void }
          | undefined
      )?.onmessage([]);
      const result = await response.json();
      demoSynctexMaps.set(
        JSON.stringify([args.projectDir, args.mainFile]),
        result.sourceMap,
      );
      return Uint8Array.from(atob(result.pdf), (char) => char.charCodeAt(0))
        .buffer;
    }
    if (
      cmd === "compile_latex_snapshot" &&
      new URLSearchParams(window.location.search).has("withPdf")
    ) {
      const activeFile = useDocumentStore
        .getState()
        .files.find(
          (file) => file.id === useDocumentStore.getState().activeFileId,
        );
      win.__editorDiffHarnessCompileContents ??= [];
      win.__editorDiffHarnessCompileContents.push(activeFile?.content ?? "");
      const response = await fetch("/examples/paper-standard/main.pdf");
      (
        args?.diagnostics as
          | { onmessage: (value: unknown[]) => void }
          | undefined
      )?.onmessage([]);
      return response.arrayBuffer();
    }
    // Automatic preview requests also run in editor-only demos without TeX.
    if (cmd === "compile_latex_snapshot")
      throw {
        code: "compile_failed",
        actual_engine: null,
        message: "LaTeX compilation is unavailable in this browser demo.",
        diagnostics: [],
      } satisfies CompileFailure;
    if (cmd === "plugin:event|listen") {
      const event = String(args.event ?? "");
      const handler = Number(args.handler);
      const listeners = eventListeners.get(event) ?? new Set<number>();
      listeners.add(handler);
      eventListeners.set(event, listeners);
      return handler;
    }
    if (cmd === "plugin:event|emit") {
      const event = String(args.event ?? "");
      for (const handler of eventListeners.get(event) ?? []) {
        callbacks.get(handler)?.({
          event,
          id: handler,
          payload: args.payload,
        });
      }
      return null;
    }
    if (cmd === "plugin:event|unlisten") {
      const event = String(args.event ?? "");
      eventListeners.get(event)?.delete(Number(args.eventId));
      return null;
    }
    if (cmd === "plugin:webview|listen" || cmd === "plugin:window|listen") {
      return Number(args.handler) || 1;
    }
    if (cmd === "plugin:webview|unlisten" || cmd === "plugin:window|unlisten") {
      return null;
    }
    if (cmd.startsWith("extensions_")) {
      const id = String(args.id);
      const settings = extensionSettings.get(id);
      const current = extensionList.extensions.find((entry) => entry.id === id);
      if (
        [
          "extensions_remove",
          "extensions_set_enabled",
          "extensions_set_mcp_enabled",
          "extensions_set_tool_enabled",
          "extensions_update_settings",
          "extensions_set_secret",
          "extensions_clear_secret",
        ].includes(cmd) &&
        (!current ||
          !args.expectedRevision ||
          current.installRevision !== args.expectedRevision)
      )
        throw new Error("Extension changed.");
      let result: InstalledExtensionSummary | null = null;
      switch (cmd) {
        case "extensions_authoring_info": {
          const sdkDir = "/mock/catalex/extensions-sdk";
          const agentsGuidePath = `${sdkDir}/AGENTS.md`;
          const schemaPath = `${sdkDir}/extension.schema.json`;
          const cliCheckCommand = "catalex-desktop --check-extension . --json";
          return {
            sdkDir,
            agentsGuidePath,
            schemaPath,
            cliCheckCommand,
            templates: [
              { id: "declarative", label: "Declarative" },
              { id: "mcp-node", label: "MCP (Node)" },
            ],
            agentPrompt: `Read ${agentsGuidePath} and ${schemaPath}. Build my extension in the starter folder and run ${cliCheckCommand} there.`,
          };
        }
        case "extensions_export_starter":
          return {
            destinationDir: args.destinationDir,
            manifestPath: `${args.destinationDir}/extension.json`,
          };
        case "extensions_invoke_sidebar_action":
          if (
            !current?.enabled ||
            args.expectedRevision !== current.installRevision ||
            args.actionIndex !== 1
          )
            throw new Error("Unknown sidebar action.");
          return {
            status: "2 papers",
            items: [
              {
                title: "Attention Is All You Need",
                subtitle: "Vaswani et al.",
                badge: "2017",
                copyText: "Vaswani et al. (2017)",
                url: "https://arxiv.org/abs/1706.03762",
              },
              {
                title: "Deep Residual Learning for Image Recognition",
                subtitle: "He et al.",
                badge: "2015",
                url: "https://arxiv.org/abs/1512.03385",
              },
            ],
          };
        case "extensions_list":
          return structuredClone(extensionList);
        case "extensions_preview_draft":
          return previewExtension();
        case "extensions_install": {
          const {
            manifest,
            digest,
            expectedPreviousRevision,
            resetsAgentTools,
            retainedSecretKeys,
          } = previewExtension();
          if (
            (args.expectedPreviousRevision ?? null) !== expectedPreviousRevision
          )
            throw new Error("Installation changed.");
          if (!manifest || !digest || digest !== args.expectedDigest)
            throw new Error(
              "Draft changed. Preview it again before installing.",
            );
          if (manifest.mcp && !args.trustMcp)
            throw new Error("Explicit trust required.");
          result = {
            id: manifest.id,
            manifest,
            enabled: extensionList.extensions[0]?.enabled ?? true,
            installRevision: crypto.randomUUID(),
            configRevision: extensionList.extensions[0]?.configRevision ?? 0,
            installedDigest: digest,
            trustedDigest: digest,
            trustedMcpSignature: digest,
            installedAt: new Date().toISOString(),
            sourcePathHint: String(args.draftDir),
            mcpEnabled: extensionList.extensions[0]?.mcpEnabled ?? false,
            enabledTools: resetsAgentTools
              ? []
              : (extensionList.extensions[0]?.enabledTools ?? []),
            discoveredTools: [],
            status: "installed",
            trusted: true,
            error: null,
          };
          extensionList.extensions = [result];
          const saved = extensionSettings.get(manifest.id);
          if (saved) saved.secretKeysSet = retainedSecretKeys;
          else
            extensionSettings.set(manifest.id, {
              values: Object.fromEntries(
                manifest.settings.flatMap((f) =>
                  "default" in f ? [[f.id, f.default]] : [],
                ),
              ),
              secretKeysSet: [],
            });
          break;
        }
        case "extensions_remove":
          extensionList.extensions = extensionList.extensions.filter(
            (e) => e.id !== id,
          );
          extensionSettings.delete(id);
          for (const role of ["author", "reviewer"] as const)
            extensionList.sidebarOrder[role] = extensionList.sidebarOrder[
              role
            ].filter((key) => key !== id);
          break;
        case "extensions_refresh_mcp_tools":
        case "extensions_set_mcp_enabled":
        case "extensions_set_tool_enabled": {
          const extension = extensionList.extensions.find((e) => e.id === id);
          if (!extension?.trusted || !extension.manifest?.mcp)
            throw new Error("MCP unavailable.");
          if (cmd === "extensions_refresh_mcp_tools") {
            extension.discoveredTools = readingTools;
            extension.lastError = null;
            extension.lastStderr = "Reading List ready · 3 tools available";
            result = extension;
          } else if (cmd === "extensions_set_mcp_enabled") {
            extension.mcpEnabled = Boolean(args.enabled);
          } else {
            const tool = String(args.tool);
            if (!extension.discoveredTools.some((t) => t.name === tool))
              throw new Error("Unknown tool.");
            extension.enabledTools = extension.enabledTools.filter(
              (name) => name !== tool,
            );
            if (args.enabled) extension.enabledTools.push(tool);
          }
          break;
        }
        case "extensions_set_enabled":
          extensionList.extensions = extensionList.extensions.map((e) =>
            e.id === id ? { ...e, enabled: Boolean(args.enabled) } : e,
          );
          break;
        case "extensions_set_sidebar_order":
          extensionList.sidebarOrder[args.role as "author" | "reviewer"] =
            args.order as string[];
          break;
        case "extensions_get_settings":
          return structuredClone(settings);
        case "extensions_update_settings":
          if (current) current.configRevision++;
          if (settings) Object.assign(settings.values, args.values);
          break;
        case "extensions_set_secret":
        case "extensions_clear_secret":
          if (current) current.configRevision++;
          if (settings) {
            settings.secretKeysSet = settings.secretKeysSet.filter(
              (key) => key !== args.key,
            );
            if (cmd === "extensions_set_secret")
              settings.secretKeysSet.push(String(args.key));
          }
          break;
        default:
          throw new Error("Unknown extension command");
      }
      await invokeFallback("plugin:event|emit", {
        event: "extensions:changed",
      });
      return structuredClone(result);
    }
    if (cmd.startsWith("zotero_")) {
      const zoteroHandled = await handleDemoZoteroCommand(
        cmd,
        args,
        async (event, payload) => {
          await invokeFallback("plugin:event|emit", { event, payload });
        },
      );
      if (zoteroHandled.handled) {
        return zoteroHandled.value;
      }
    }
    return dispatchMockDefault(cmd, args);
  };

  win.__TAURI_INTERNALS__ = {
    ...existing,
    metadata: existing.metadata ?? {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback:
      existing.transformCallback ??
      ((callback, once = false) => {
        const id = callbackId++;
        callbacks.set(id, (...args: unknown[]) => {
          callback(...args);
          if (once) callbacks.delete(id);
        });
        return id;
      }),
    unregisterCallback:
      existing.unregisterCallback ??
      ((id) => {
        callbacks.delete(id);
      }),
    invoke: async (cmd, args = {}) => {
      if (
        [
          "desktop:chat:checkpoint-load",
          "desktop:chat:checkpoint-save",
          "desktop:chat:messages",
          "desktop:chat:search",
          "desktop:chat:append-review",
          "desktop:chat:fork",
          "desktop:chat:cancel-fork",
          "desktop:chat:prepare-turn",
          "desktop:chat:sync-shared",
        ].includes(cmd)
      )
        return chatCheckpointCommand(cmd, args);
      return invokeFallback(cmd, args);
    },
    convertFileSrc: existing.convertFileSrc ?? ((filePath) => filePath),
    plugins: {
      path: {
        sep: existing.plugins?.path?.sep ?? "/",
        delimiter: existing.plugins?.path?.delimiter ?? ":",
      },
    },
  };
}
