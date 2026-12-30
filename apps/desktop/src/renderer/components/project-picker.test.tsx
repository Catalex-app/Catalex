import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { useSettingsStore } from "@/stores/settings-store";
import { useAntigravitySetupStore } from "@/stores/antigravity-setup-store";
import { useProjectStore } from "@/stores/project-store";
import { useMissingProjectFolders } from "@/hooks/use-missing-project-folders";
import { useProjectOwnership } from "@/hooks/use-project-ownership";
import { ProjectPicker } from "./project-picker";

vi.mock("./workspace/sidebar", () => ({
  HANDWRITTEN_CAT_FONT: "sans-serif",
  Sidebar: ({
    wizardPanelActions,
    wizardPanel,
  }: {
    wizardPanelActions: ReactNode;
    wizardPanel: ReactNode;
  }) => (
    <>
      {wizardPanelActions}
      {wizardPanel}
    </>
  ),
  CollapsibleSectionBody: () => null,
}));
vi.mock("@/lib/latex-compiler", () => ({
  detectTexlive: async () => ({ available: true, engines: [] }),
}));

it("checks enabled Antigravity on Welcome, shows its version and keeps Check again busy during discovery", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useSettingsStore.setState({
    enabledProviders: {
      claude: false,
      codex: false,
      pi: false,
      antigravity: true,
    },
  });
  const check = vi.fn(async () => ({
    installed: true,
    version: "agy 1.2.3",
    models: [],
  }));
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "check_antigravity_status" ? check() : undefined,
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProjectPicker />));
    const refresh = container.querySelector<HTMLButtonElement>(
      '[aria-label="Check again"]',
    )!;
    expect(container.textContent).toContain("Antigravityagy 1.2.3");
    expect(check).toHaveBeenCalledTimes(1);
    await act(async () => refresh.click());
    expect(check).toHaveBeenCalledTimes(2);
    act(() => useAntigravitySetupStore.setState({ status: "checking" }));
    expect(container.textContent).toContain("AntigravityChecking");
    expect(refresh.disabled).toBe(true);
    expect(refresh.getAttribute("aria-busy")).toBe("true");
    act(() =>
      useSettingsStore.getState().setProviderEnabled("antigravity", false),
    );
    expect(container.textContent).not.toContain("Antigravity");
    expect(refresh.disabled).toBe(false);
    await act(async () => refresh.click());
    expect(check).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("probes only changed Welcome paths and roles, plus focus and ownership notifications", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const before = useProjectStore.getState();
  const previous = window.catalex;
  const listen = vi.fn(() => () => {});
  window.catalex = { listen } as unknown as typeof window.catalex;
  const root = createRoot(document.createElement("div"));
  function Probes() {
    useMissingProjectFolders();
    useProjectOwnership();
    return null;
  }
  const missing = vi.fn(() => []);
  const owners = vi.fn(() => ({}));
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "desktop:project:missing" ? missing() : owners(),
  );
  const project = { path: "/paper", name: "Paper", lastOpened: 1 };
  try {
    useProjectStore.setState({ recentProjects: [project] });
    await act(async () => root.render(<Probes />));
    await act(async () =>
      useProjectStore
        .getState()
        .setRecentProjectLastActiveFile("/paper", "main.tex"),
    );
    await act(async () =>
      useProjectStore.setState({
        recentProjects: [
          { ...project, name: "New", lastOpened: 2, lastActiveFile: "note.md" },
        ],
      }),
    );
    expect(missing).toHaveBeenCalledOnce();
    expect(owners).toHaveBeenCalledOnce();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      const callback = vi
        .mocked(window.catalex!.listen)
        .mock.calls.find(
          ([event]) => event === "project-ownership-changed",
        )![1];
      callback(null);
    });
    expect(missing).toHaveBeenCalledTimes(2);
    expect(owners).toHaveBeenCalledTimes(2);
    await act(async () =>
      useProjectStore.setState({
        recentProjects: [{ ...project, role: "reviewer" }],
      }),
    );
    expect(missing).toHaveBeenCalledTimes(2);
    expect(owners).toHaveBeenCalledTimes(3);
    for (const paths of [["/a", "/b"], ["/a", "/c"], ["/c"]]) {
      await act(async () =>
        useProjectStore.setState({
          recentProjects: paths.map((path) => ({ ...project, path })),
        }),
      );
    }
    expect(missing).toHaveBeenCalledTimes(5);
    expect(owners).toHaveBeenCalledTimes(6);
  } finally {
    act(() => root.unmount());
    window.catalex = previous;
    useProjectStore.setState(before, true);
    vi.mocked(invoke).mockReset();
    vi.unstubAllGlobals();
  }
});
