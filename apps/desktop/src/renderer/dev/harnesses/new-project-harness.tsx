import { dispatchMockDefault } from "../strict-mock-dispatcher";
import { ensureDesktopBrowserMocks } from "../desktop-browser-mocks";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { ProjectPicker } from "@/components/project-picker";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import { useCodexSetupStore } from "@/stores/codex-setup-store";
import { useProjectStore } from "@/stores/project-store";

declare global {
  interface Window {
    __newProjectHarness?: {
      openedUrls: string[];
      openFolderCount: number;
      /** Folders the demo treats as gone, as after a rename outside the app. */
      missing: string[];
    };
  }
}

const PAPERS = "/Users/researcher/Papers";
const MB = 1024 ** 2;
// The folder picker cannot open in a browser, so "Choose" and "Add Folder"
// take these in turn: first a folder with none of the project's files, then
// the renamed one.
const PICKED_FOLDERS = [`${PAPERS}/unrelated-notes`, `${PAPERS}/camera-ready`];

function ensureNewProjectHarnessMocks() {
  if (typeof window === "undefined") return;

  const win = window as Window & {
    __TAURI_INTERNALS__?: {
      invoke?: (
        cmd: string,
        args?: Record<string, unknown>,
        options?: unknown,
      ) => Promise<unknown>;
    };
  };
  if (win.__newProjectHarness) return;

  useClaudeSetupStore.setState({ status: "ready", version: "test" });
  useCodexSetupStore.setState({ status: "ready", version: "test" });
  const day = 24 * 60 * 60 * 1000;
  useProjectStore.setState({
    lastProjectFolder: PAPERS,
    recentProjects: [
      {
        path: `${PAPERS}/iclr-2027`,
        name: "ICLR 2027 Rebuttal",
        role: "author",
        lastOpened: Date.now() - 2 * 60 * 60 * 1000,
      },
      {
        path: `${PAPERS}/iclr-2027`,
        name: "iclr-2027",
        role: "reviewer",
        lastOpened: Date.now() - day,
      },
      {
        path: `${PAPERS}/camera-ready-draft`,
        name: "Camera Ready",
        role: "author",
        lastOpened: Date.now() - 6 * day,
      },
    ],
  });
  ensureDesktopBrowserMocks();
  const existing = win.__TAURI_INTERNALS__!;
  const existingInvoke = existing.invoke;
  const openedUrls: string[] = [];
  const harness = {
    openedUrls,
    openFolderCount: 0,
    missing: [`${PAPERS}/camera-ready-draft`],
  };

  win.__newProjectHarness = harness;
  win.__TAURI_INTERNALS__ = {
    ...existing,
    invoke: async (cmd, args, options) => {
      if (cmd === "plugin:dialog|open") {
        return PICKED_FOLDERS[
          harness.openFolderCount++ % PICKED_FOLDERS.length
        ];
      }
      if (cmd === "plugin:shell|open") {
        const path = args?.path;
        if (typeof path === "string") {
          openedUrls.push(path);
        }
        return null;
      }
      if (cmd === "plugin:path|resolve_directory") return "/Users/researcher";
      if (cmd === "plugin:path|join")
        return (args?.paths as string[]).join("/").replace(/\/+/g, "/");
      if (cmd === "git_overleaf_token_detect") return null;
      if (cmd === "open_settings_window") return null;
      if (cmd === "desktop:project:owners") return {};
      if (cmd === "desktop:project:missing")
        return (args?.paths as string[]).filter((folder) =>
          harness.missing.includes(folder),
        );
      if (cmd === "desktop:storage:list") {
        const folder = (args?.recentPaths as string[] | undefined)?.[0] ?? "";
        const stored = (id: string, role: string, totalBytes: number) => ({
          id,
          role,
          name: folder.split("/").pop(),
          paths: [folder],
          sourceAvailable: !harness.missing.includes(folder),
          isOpen: false,
          isRecent: true,
          duplicate: false,
          totalBytes,
        });
        return {
          projects: [
            stored("11111111-1111-4111-8111-111111111111", "author", 148 * MB),
            stored("22222222-2222-4222-8222-222222222222", "reviewer", 36 * MB),
          ],
        };
      }
      if (cmd === "desktop:project:relocate") {
        const target = String(args?.to ?? "");
        if (target.endsWith("/unrelated-notes") && args?.force !== true)
          return { status: "mismatch" };
        harness.missing = harness.missing.filter(
          (folder) => folder !== args?.from,
        );
        return { status: "moved" };
      }
      return existingInvoke
        ? existingInvoke(cmd, args, options)
        : dispatchMockDefault(cmd, args);
    },
  };
}

export function NewProjectHarness() {
  ensureNewProjectHarnessMocks();
  return (
    <>
      <ProjectPicker />
      <NewProjectDialog />
    </>
  );
}
