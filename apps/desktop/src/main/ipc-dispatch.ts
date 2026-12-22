import path from "node:path";
import type { BrowserWindow } from "electron";
import { APP_PROTOCOL } from "../branding";
import { type FileAccess, filesystemCommand } from "./file-access";
import type { NativeService, Reply } from "./service";
import type {
  createWindowProjects,
  ReviewerWindowContext,
  WindowSender,
} from "./window-projects";

type SenderEvent = Pick<Electron.IpcMainInvokeEvent, "sender" | "senderFrame">;

interface IpcDependencies {
  windows: ReadonlyMap<string, BrowserWindow>;
  projects: Pick<
    ReturnType<typeof createWindowProjects>,
    "captureSender" | "isSwitching"
  >;
  developmentUrl?: string;
  files: FileAccess;
  hostCommand: (
    sender: WindowSender,
    command: string,
    args: Record<string, any>,
  ) => Promise<Reply | undefined>;
  request: NativeService["request"];
  send: (win: BrowserWindow, name: string, payload: unknown) => void;
}

const reviewerGitCommands = new Set([
  "git_conflict_file_content",
  "git_credential_respond",
  "git_head_file_content",
  "git_ignored_paths",
  "git_panel_abort_operation",
  "git_panel_branches",
  "git_panel_changed_files",
  "git_panel_checkout_branch",
  "git_panel_commit_selected",
  "git_panel_conflict_file_bytes",
  "git_panel_conflicts",
  "git_panel_continue_rebase",
  "git_panel_force_push",
  "git_panel_graph",
  "git_panel_history",
  "git_panel_pull",
  "git_panel_pull_flow",
  "git_panel_pull_status",
  "git_panel_push",
  "git_panel_push_recovery_preview",
  "git_panel_rebase_onto",
  "git_panel_reopen_conflict",
  "git_panel_reset_selected",
  "git_panel_resolve_conflict",
  "git_panel_resolve_conflict_side",
  "git_panel_stash_apply",
  "git_panel_stash_drop",
  "git_panel_stash_files",
  "git_panel_stash_list",
  "git_panel_stash_pop",
  "git_panel_status",
  "git_project_complete_setup",
  "git_project_connect_remote",
  "git_project_delete_remote",
  "git_project_remote_configuration",
  "git_project_save_remote",
  "git_remote_inspect",
  "git_worktree_file_line_stats",
]);

function reviewerDraftWriteRoot(
  reviewer: ReviewerWindowContext,
  destination: unknown,
) {
  if (typeof destination !== "string" || !path.isAbsolute(destination))
    return undefined;
  const drafts = path.join(
    path.dirname(reviewer.agentProjectRoot),
    "agent-workspaces",
  );
  const [session, candidate, file] = path
    .relative(drafts, destination)
    .split(path.sep);
  if (
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(session) &&
    candidate === "candidate" &&
    file
  )
    return path.join(drafts, session, candidate);
  return undefined;
}

export function createDesktopIpc({
  windows,
  projects,
  developmentUrl,
  files,
  hostCommand,
  request,
  send,
}: IpcDependencies) {
  function trustedSender(event: SenderEvent) {
    const win = [...windows.values()].find(
      (candidate) => candidate.webContents === event.sender,
    );
    if (
      !win ||
      projects.isSwitching(win) ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error("Untrusted desktop request.");
    }
    const url = new URL(event.senderFrame.url);
    const valid = developmentUrl
      ? url.origin === new URL(developmentUrl).origin
      : url.protocol === `${APP_PROTOCOL}:` && url.host === "app";
    if (!valid) throw new Error("Untrusted desktop origin.");
    return win;
  }

  async function dispatch(
    win: BrowserWindow,
    command: string,
    args: Record<string, any>,
  ): Promise<Reply> {
    const sender = projects.captureSender(win);
    const { senderId, reviewer } = sender;
    const settings =
      senderId === "settings" && windows.get("settings") === win && !reviewer;
    if (command === "zotero_set_connector_settings" && !settings)
      throw new Error("Zotero connector changes require Settings.");
    if (command === "save_file_if_unchanged") {
      const { projectRoot, filePath } = args;
      if (reviewer && projectRoot !== reviewer.projectRoot)
        throw new Error("Expected the registered Reviewer project.");
      if (
        typeof filePath !== "string" ||
        !filePath ||
        path.isAbsolute(filePath) ||
        filePath.split(path.sep).includes("..")
      )
        throw new Error("Invalid project file path.");
      const root = await files.check(projectRoot);
      await files.check(
        path.join(root, filePath),
        reviewer?.projectRoot,
        false,
      );
    }
    if (command.startsWith("extensions_") && !settings) {
      if (command === "extensions_list") {
        const reply = await request(senderId, command, {});
        if ("error" in reply) return reply;
        const list =
          reply.result as import("../renderer/lib/extensions/custom-types").ExtensionList;
        const role = reviewer ? "reviewer" : "author";
        const eligible = list.extensions.filter((ext) =>
          ext.manifest?.roles.includes(role),
        );
        const ids = new Set(eligible.map((ext) => ext.id));
        if (!reviewer) ids.add("zotero");
        const sidebarOrder = {
          author: [] as string[],
          reviewer: [] as string[],
        };
        sidebarOrder[role] = list.sidebarOrder[role].filter((id) =>
          ids.has(id),
        );
        return {
          result: {
            sidebarOrder,
            extensions: eligible.map(
              ({
                id,
                installRevision,
                configRevision,
                enabled,
                manifest,
                status,
                trusted,
              }) => ({
                id,
                installRevision,
                configRevision,
                enabled,
                status,
                trusted,
                manifest: manifest && {
                  ...manifest,
                  mcp: undefined,
                  settings: [],
                },
              }),
            ),
          },
        };
      }
      if (command !== "extensions_invoke_sidebar_action")
        throw new Error("Extension management requires Settings.");
    }
    if (
      reviewer &&
      (command.startsWith("desktop:storage:") ||
        command.startsWith("history_") ||
        command === "desktop:project:trash")
    )
      throw new Error("This action is unavailable in reviewer mode.");
    if (
      reviewer &&
      ((command.startsWith("git_") && !reviewerGitCommands.has(command)) ||
        command === "export_markdown_pdf_native")
    )
      throw new Error("Source editing is unavailable in reviewer mode.");
    if (command.startsWith("desktop:fs:")) {
      const action = command.slice(11);
      const read = [
        "readTextFile",
        "readFile",
        "readDir",
        "exists",
        "stat",
      ].includes(action);
      if (
        reviewer &&
        !read &&
        !["writeTextFile", "mkdir", "copyFile"].includes(action)
      )
        throw new Error("This file operation is unavailable in Reviewer mode.");
      const draftRoot =
        reviewer && action === "writeTextFile"
          ? reviewerDraftWriteRoot(reviewer, args.path)
          : undefined;
      const access = draftRoot ? files.forDraft() : files;
      if (draftRoot) await access.grant(draftRoot);
      return {
        result: await filesystemCommand(
          access,
          action,
          args,
          read ? undefined : (draftRoot ?? reviewer?.projectRoot),
        ),
      };
    }
    const reply = await hostCommand(sender, command, args);
    if (reply !== undefined) return reply;
    if (command.startsWith("desktop:") || command.startsWith("__"))
      throw new Error(`Unknown desktop operation: ${command}`);
    if (command === "reviewer_agent_sync_papers") {
      if (!reviewer)
        throw new Error("This action requires a reviewer workspace.");
      return request(senderId, command, {
        ...args,
        projectRoot: reviewer.projectRoot,
      });
    }
    return request(senderId, command, args);
  }

  async function invoke(
    event: SenderEvent,
    command: unknown,
    args: unknown,
  ): Promise<Reply> {
    try {
      const win = trustedSender(event);
      if (
        typeof command !== "string" ||
        !args ||
        typeof args !== "object" ||
        Array.isArray(args)
      )
        throw new Error("Invalid desktop request.");
      return await dispatch(win, command, args);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  function emit(event: SenderEvent, name: unknown, payload: unknown) {
    trustedSender(event);
    if (
      typeof name !== "string" ||
      !["debug-log-entry", "debug-log-sync-request", "debug-log-sync"].includes(
        name,
      )
    )
      throw new Error("Unknown application event.");
    for (const win of windows.values()) send(win, name, payload);
  }

  return { trustedSender, invoke, emit };
}
