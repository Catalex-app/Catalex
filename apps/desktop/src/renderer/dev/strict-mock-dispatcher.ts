declare global {
  interface Window {
    __catalexUnhandledCommands?: { command: string; args: unknown }[];
  }
}

// Only operations with a meaningful empty state belong here. Stateful demos
// handle their own commands first. Factories keep mutable replies independent.
const defaults = new Map<string, () => unknown>([
  ["js_log", () => null], // No native log sink.
  ["desktop:project:missing", () => []], // Demo recent folders are present.
  ["dispose_codex_session", () => null], // No Codex process to stop.
  ["dispose_claude_session", () => null], // No Claude bridge to close.
  ["dispose_pi_session", () => null], // No Pi subprocess to close.
  ["dispose_antigravity_session", () => null], // No Antigravity session to close.
  ["check_cli_updates", () => ({})], // Offline unless a demo supplies versions.
  ["check_antigravity_status", () => ({ installed: false })], // No local CLI.
  // Pi is absent unless a provider harness supplies it.
  [
    "check_pi_status",
    () => ({
      installed: false,
      binary_path: null,
      config_directory: null,
      version: null,
      error: "Pi is not installed.",
    }),
  ],
  ["plugin:app|version", () => __APP_VERSION__], // Use Vite's packaged version.
  ["desktop:updater:check", () => null], // No release in the browser updater.
  // No local TeX installation outside the setup and compilation demos.
  [
    "detect_texlive",
    () => ({
      installations: [],
      available: false,
      engines: [],
      latexmkAvailable: false,
      binaryPaths: {},
      version: null,
    }),
  ],
  // Match the Git panel's native status for a folder outside a repository.
  [
    "git_panel_status",
    () => ({
      repo_found: false,
      branch: null,
      upstream_branch: null,
      ahead: 0,
      behind: 0,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      conflicted: 0,
      operation: null,
      can_push: false,
    }),
  ],
  ["git_panel_conflicts", () => ({ rebasing: false, files: [] })], // No merge in progress.
  ["git_panel_changed_files", () => []], // No working tree changes.
  ["git_worktree_file_line_stats", () => []], // No changed lines to annotate.
  ["git_ignored_paths", () => []], // No ignore rules in browser projects.
  ["detect_editors", () => []], // Browsers have no installed desktop editors.
  ["list_shared_sessions", () => []], // No archived conversations by default.
  ["list_agent_questions", () => []], // No pending questions from native agents.
  ["list_agent_workspaces", () => []], // No previous draft processes to recover.
  ["slash_commands_list", () => []], // No provider skills installed.
  ["history_init", () => null], // In-memory history needs no repository setup.
  ["history_snapshot", () => null], // No disk change to snapshot.
  ["history_list", () => []], // No stored snapshots.
  ["history_label_counts", () => ({})], // No labels on an empty history.
  // Empty in-memory histories use no disk space.
  [
    "history_storage_info",
    () => ({
      usageBytes: 0,
      limitBytes: 0,
      snapshotCount: 0,
      protectedSnapshotCount: 0,
    }),
  ],
  ["watch_project_files", () => null], // Demos emit filesystem events themselves.
  ["unwatch_project_files", () => null], // No native watcher to stop.
  ["plugin:window|is_fullscreen", () => false], // Browser fixtures start windowed.
  ["plugin:window|set_title", () => null], // No native title bar to update.
  ["plugin:window|show", () => null], // The browser page is already visible.
  ["plugin:webview|set_webview_zoom", () => null], // No native webview zoom.
]);

export function dispatchMockDefault(command: string, args: unknown) {
  const handler = defaults.get(command);
  if (handler) return handler();
  (window.__catalexUnhandledCommands ??= []).push({ command, args });
  throw new Error(`Unhandled desktop mock command: ${command}`);
}
