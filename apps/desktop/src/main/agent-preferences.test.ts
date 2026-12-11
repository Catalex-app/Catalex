import { describe, expect, it, vi } from "vitest";
import { GlobalAgentPreferences } from "./agent-preferences";

describe("global agent preferences projection", () => {
  it("reads only agent connection/model preferences without copying project state", async () => {
    const source = JSON.stringify({
      version: 26,
      state: {
        enabledProviders: { claude: false, codex: true, pi: true },
        piBinaryPath: "/custom/pi",
        piConfigDirectory: "/custom/pi-config",
        customModels: [
          {
            provider: "codex",
            id: "legacy-model",
            effort: "high",
            displayName: "Saved model",
            privateData: "excluded",
          },
        ],
        defaultPiModel: "provider/model",
        defaultPiReasoningEffort: "high",
        workspacePreferencesByProject: { "/author-only": { mode: "artisan" } },
        globalAgentPrompt: "author instructions",
        defaultAgentExecutionMode: "edit",
        chats: ["author conversation"],
        editorFontSize: 19,
      },
    });
    const publish = vi.fn();
    const bridge = new GlobalAgentPreferences(async () => source, publish);
    const snapshot = await bridge.read();
    expect(snapshot.preferences).toEqual({
      enabledProviders: { claude: false, codex: true, pi: true },
      piBinaryPath: "/custom/pi",
      piConfigDirectory: "/custom/pi-config",
      customModels: [
        {
          provider: "codex",
          id: "legacy-model",
          effort: "high",
          displayName: "Saved model",
        },
      ],
      defaultPiModel: "provider/model",
      defaultPiReasoningEffort: "high",
    });
    expect(JSON.stringify(snapshot)).not.toContain("author");
    expect(publish).toHaveBeenCalledTimes(1);
    expect(await bridge.read()).toEqual(snapshot);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("publishes revisions only for shared changes and never rewrites canonical settings", async () => {
    let source = JSON.stringify({
      state: { defaultCodexModel: "first", workspacePreferencesByProject: {} },
      version: 26,
    });
    const publish = vi.fn();
    const bridge = new GlobalAgentPreferences(async () => source, publish);
    const first = await bridge.read();
    source = JSON.stringify({
      state: {
        defaultCodexModel: "first",
        workspacePreferencesByProject: { "/a": { mode: "artisan" } },
      },
      version: 26,
    });
    expect((await bridge.read()).revision).toBe(first.revision);
    source = JSON.stringify({
      state: { defaultCodexModel: "second" },
      version: 26,
    });
    expect((await bridge.read()).revision).toBe(first.revision + 1);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("preserves malformed canonical storage and recovers after it is repaired", async () => {
    let source = "{broken settings";
    const bridge = new GlobalAgentPreferences(async () => source, vi.fn());
    await expect(bridge.read()).rejects.toThrow();
    expect(source).toBe("{broken settings");
    source = JSON.stringify({ state: { defaultAgent: "pi" }, version: 26 });
    expect((await bridge.read()).preferences.defaultAgent).toBe("pi");
  });
});
