import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { invoke } from "@/lib/desktop/core";
import { useSettingsStore } from "@/stores/settings-store";
import { useAntigravitySetupStore } from "@/stores/antigravity-setup-store";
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
