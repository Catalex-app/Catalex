import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectSidebarPanel } from "./project-sidebar-panel";
import { useProjectStore } from "@/stores/project-store";

vi.mock("@/components/ui/tooltip", () => ({
  Hint: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/stores/project-store", async () => {
  const { create } = await import("zustand");
  return {
    MIN_PROJECT_SIDEBAR_WIDTH: 200,
    MAX_PROJECT_SIDEBAR_WIDTH: 420,
    useProjectStore: create((set) => ({
      sidebarWidthsByProject: {},
      setProjectSidebarWidth: (path: string, width: number | null) =>
        set({ sidebarWidthsByProject: { [path]: width ?? undefined } }),
    })),
  };
});

afterEach(() => vi.unstubAllGlobals());

it.each([
  "left",
  "right",
] as const)("resizes a %s sidebar toward the workspace and keeps its handle on the inner edge", (side) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useProjectStore.setState({ sidebarWidthsByProject: {} });
  const host = document.createElement("div");
  const root = createRoot(host);
  const toggle = vi.fn();
  try {
    act(() =>
      root.render(
        <ProjectSidebarPanel
          projectRoot="/paper"
          side={side}
          collapsed={false}
          transitioning={false}
          onToggle={toggle}
        >
          Files
        </ProjectSidebarPanel>,
      ),
    );
    const separator = host.querySelector('[role="separator"]') as HTMLElement;
    const panel = host.querySelector("[data-project-sidebar]") as HTMLElement;
    expect(host.firstElementChild).toBe(side === "right" ? separator : panel);
    const key = (value: string) =>
      act(() =>
        separator.dispatchEvent(
          new KeyboardEvent("keydown", { key: value, bubbles: true }),
        ),
      );
    key(side === "right" ? "ArrowLeft" : "ArrowRight");
    expect(panel.style.width).toBe("250px");
    key(side === "right" ? "ArrowRight" : "ArrowLeft");
    expect(panel.style.width).toBe("240px");
    key(side === "right" ? "ArrowRight" : "ArrowLeft");
    expect(panel.style.width).toBe("230px");
    key("End");
    expect(panel.style.width).toBe("420px");
    key("Home");
    expect(panel.style.width).toBe("200px");
    separator.setPointerCapture = vi.fn();
    separator.releasePointerCapture = vi.fn();
    const pointer = (type: string, clientX: number) =>
      act(() =>
        separator.dispatchEvent(
          new MouseEvent(type, { clientX, button: 0, bubbles: true }),
        ),
      );
    pointer("pointerdown", 500);
    pointer("pointermove", side === "right" ? 440 : 560);
    expect(panel.style.width).toBe("260px");
    pointer("pointerup", side === "right" ? 440 : 560);
    expect(useProjectStore.getState().sidebarWidthsByProject["/paper"]).toBe(
      260,
    );
    key("Enter");
    expect(toggle).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
  }
});
