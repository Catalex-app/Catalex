import { toast } from "sonner";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { CustomExtensionSettings } from "./custom-extension-settings";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const extension = {
  id: "notes",
  installedAt: "",
  installRevision: "first",
  configRevision: 0,
  installedDigest: "v1",
  sourcePathHint: "",
  trustedDigest: "v1",
  trustedMcpSignature: "ok",
  trusted: true,
  enabled: true,
  status: "installed" as const,
  error: null,
  enabledTools: [],
  discoveredTools: [],
  mcpEnabled: false,
  manifest: {
    schemaVersion: 1 as const,
    id: "notes",
    name: "Notes",
    version: "1",
    description: "Notes",
    roles: [],
    settings: [],
    mcp: { command: "node", args: [], env: {}, timeoutSeconds: 10 },
  },
};
it("discovers once per trusted snapshot and shows only available diagnostics", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const refresh = vi
    .spyOn(useCustomExtensionsStore.getState(), "refreshMcpTools")
    .mockResolvedValue(extension);
  const render = (
    overrides: {
      trusted?: boolean;
      installRevision?: string;
      configRevision?: number;
      discoveredTools?: { name: string; description: string }[];
      lastError?: string;
      lastStderr?: string;
    } = {},
  ) =>
    act(async () =>
      root.render(
        <CustomExtensionSettings extension={{ ...extension, ...overrides }} />,
      ),
    );
  try {
    await render({ trusted: false });
    expect(refresh).not.toHaveBeenCalled();
    expect(
      node.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled,
    ).toBe(true);
    await render({ lastError: "Initialization failed", lastStderr: "  " });
    expect(node.querySelector('[role="alert"]')?.textContent).toBe(
      "Initialization failed",
    );
    expect(node.querySelector("details")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    await render();
    await render({ lastStderr: "server ready" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(node.textContent).toContain("No tools discovered yet.");
    expect(node.querySelector("details")?.open).toBe(false);
    expect(node.querySelector("details pre")?.textContent).toBe("server ready");
    await render({ installRevision: "second" });
    expect(refresh).toHaveBeenCalledTimes(2);
    const updated = {
      installRevision: "second",
      configRevision: 1,
      discoveredTools: [{ name: "lookup", description: "Find" }],
    };
    await render(updated);
    await render(updated);
    expect(refresh).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
  }
});

it("retains saved controls on read failure and reports failed saves after navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const state = useCustomExtensionsStore.getState();
  let failRead!: (error: Error) => void;
  let failWrite!: (error: Error) => void;
  const alert = vi.spyOn(toast, "error").mockReturnValue("error");
  vi.spyOn(state, "getSettings")
    .mockResolvedValueOnce({ values: { sync: false }, secretKeysSet: [] })
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failRead = reject;
        }),
    );
  vi.spyOn(state, "updateSettings")
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failWrite = reject;
        }),
    );
  const manifest = {
    ...extension.manifest,
    mcp: undefined,
    settings: [{ id: "sync", label: "Sync", type: "boolean" as const }],
  };
  await act(async () =>
    root.render(
      <CustomExtensionSettings extension={{ ...extension, manifest }} />,
    ),
  );
  const control = node.querySelector<HTMLButtonElement>('[role="switch"]')!;
  await act(async () => control.click());
  expect(control.getAttribute("aria-checked")).toBe("true");
  await act(async () => failRead(new Error("offline")));
  expect(node.querySelector('[role="alert"]')?.textContent).toContain(
    "offline",
  );
  expect(node.querySelector('[role="switch"]')).toBe(control);
  await act(async () => control.click());
  act(() => root.unmount());
  await act(async () => failWrite(new Error("sensitive")));
  expect(alert).toHaveBeenCalledWith("Could not save extension settings.");
});
