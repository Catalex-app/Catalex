import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { CustomExtensionSettings } from "./custom-extension-settings";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("discovers once per trusted snapshot and shows only available diagnostics", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const extension = {
    id: "notes",
    installedAt: "",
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
  const refresh = vi
    .spyOn(useCustomExtensionsStore.getState(), "refreshMcpTools")
    .mockResolvedValue(extension);
  const render = (
    overrides: {
      trusted?: boolean;
      installedDigest?: string;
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
    await render({ installedDigest: "v2" });
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});
