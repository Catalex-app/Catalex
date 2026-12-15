import { useWhatsNew } from "@/hooks/use-whats-new";
import { Toaster } from "@/components/ui/sonner";
import { useUpdaterStore } from "@/stores/updater-store";
import { ThemeProvider } from "next-themes";
import { ProjectPicker } from "@/components/project-picker";
import { SettingsWindow } from "@/components/settings/settings-window";
import { useSettingsStore } from "@/stores/settings-store";
import { browserHarness } from "@/lib/desktop/bridge";
import { ensureDesktopBrowserMocks } from "../desktop-browser-mocks";

type Stage = "downloading" | "ready" | "error" | "quiet";
declare global {
  interface Window {
    __updaterHarness?: {
      openedUrls: string[];
      calls: string[];
      scenario: string;
      transition: (stage: Stage, percent?: number) => void;
    };
  }
}
function prepare() {
  if (window.__updaterHarness) return;
  ensureDesktopBrowserMocks();
  useSettingsStore.setState({
    enabledProviders: { claude: false, codex: false, pi: false },
  });
  const params = new URLSearchParams(location.search);
  if (params.get("notes") === "demo")
    useSettingsStore.setState({ lastSeenVersion: "0.4.0" });
  let finish:
    | ((snapshot: import("../../../update-types").UpdateSnapshot) => void)
    | undefined;
  const state = {
    transition(stage: Stage, percent = 42) {
      const store = useUpdaterStore.getState();
      const snapshot = {
        revision: store.revision + 1,
        checking: false,
        update: store.update,
        status: "ready" as const,
        download:
          stage === "ready"
            ? ("downloaded" as const)
            : stage === "downloading" || stage === "quiet"
              ? {
                  percent,
                  remainingSeconds: percent ? (100 - percent) * 2 : undefined,
                  quiet: stage === "quiet",
                }
              : undefined,
        downloadError:
          stage === "error"
            ? "Download failed. Try again or view the release."
            : undefined,
      };
      store.acceptSnapshot(snapshot);
      if (stage === "ready" || stage === "error") {
        finish?.(snapshot);
        finish = undefined;
      }
    },
    openedUrls: [] as string[],
    calls: [] as string[],
    scenario: params.get("scenario") || "available",
  };
  window.__updaterHarness = state;
  const harness = browserHarness()!;
  const fallback = harness.invoke.bind(harness);
  harness.invoke = async (command, args, options) => {
    state.calls.push(command);
    if (command === "desktop:updater:download") {
      // `&play` walks a download to the end, for checking the motion by eye.
      if (params.has("play")) {
        let percent = 0;
        const timer = setInterval(() => {
          percent += 4;
          if (percent < 100) state.transition("downloading", percent);
          else {
            clearInterval(timer);
            state.transition("ready");
          }
        }, 200);
      }
      state.transition("downloading", params.has("play") ? 0 : 42);
      return new Promise((resolve) => {
        finish = resolve;
      });
    }
    if (command === "desktop:updater:restart") return;
    if (command === "desktop:updater:check") {
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.min(
            10_000,
            Math.max(0, Number(params.get("update-delay")) || 150),
          ),
        ),
      );
      if (state.scenario === "error")
        throw new Error(
          "Could not reach GitHub. Check your connection and try again.",
        );
      if (state.scenario === "unavailable")
        return {
          unavailable: true,
          message: "Update checks are unavailable until releases are public.",
        };
      if (state.scenario === "current") return null;
      return {
        mode: state.scenario === "automatic" ? "automatic" : "manual",
        version: "0.1.1-beta",
        body: "A beta update",
        releaseUrl:
          "https://github.com/Catalex-app/Catalex/releases/tag/v0.1.1-beta",
      };
    }
    if (command === "open_settings_window") {
      const url = new URL(location.href);
      url.searchParams.set("view", "settings");
      url.searchParams.set("scenario", state.scenario);
      url.searchParams.set(
        "section",
        (args as { section?: string })?.section ?? "appearance",
      );
      window.open(url.href, "catalex-updater-settings");
      return;
    }
    if (command === "plugin:app|version")
      return params.has("notes") ? "0.5.0" : "0.1.0-beta";
    if (command === "desktop:updater:notes") {
      if (params.get("notes") === "error") throw new Error("Offline");
      // `notes=demo` shows the real 0.5.0 entry, for checking the look by eye.
      if (params.get("notes") === "demo") {
        const { default: changelog } = await import(
          "../../../../../../CHANGELOG.md?raw"
        );
        return changelog.split("## [0.5.0]")[1].split("\n## [")[0].trim();
      }
      return sessionStorage.getItem("releaseBody");
    }
    if (command === "plugin:shell|open") {
      state.openedUrls.push((args as { path: string }).path);
      return;
    }
    return fallback(command, args, options);
  };
  void useUpdaterStore.getState().checkForUpdate(false);
}
export function UpdaterHarness() {
  prepare();
  const settings =
    new URLSearchParams(location.search).get("view") === "settings";
  const whatsNew = useWhatsNew(
    !settings && new URLSearchParams(location.search).has("notes"),
  );
  return (
    <ThemeProvider attribute="class" defaultTheme="light">
      <div className="h-screen">
        {settings ? (
          <SettingsWindow />
        ) : (
          <>
            <ProjectPicker />
            {whatsNew.dialog}
            <Toaster />
          </>
        )}
      </div>
    </ThemeProvider>
  );
}
