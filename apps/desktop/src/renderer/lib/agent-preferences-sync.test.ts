import { describe, expect, it, vi } from "vitest";
import type {
  AgentPreferences,
  AgentPreferencesSnapshot,
} from "../../agent-preferences";
import { synchronizeAgentPreferences } from "./agent-preferences-sync";

const defaults: AgentPreferences = {
  enabledProviders: { claude: true, codex: true, pi: false },
  defaultAgent: "codex",
  customModels: [],
  defaultClaudeModel: "default",
  defaultClaudeEffortLevel: "medium",
  defaultCodexModel: "default",
  defaultCodexReasoningEffort: "medium",
  piBinaryPaths: null,
  piConfigDirectories: null,
  piBinaryPath: "",
  piConfigDirectory: "",
  defaultPiModel: "",
  defaultPiReasoningEffort: "medium",
};

describe("agent preferences across review partitions", () => {
  it("hydrates the selected Pi installation and its matching model together", async () => {
    let state = { ...defaults };
    await synchronizeAgentPreferences({
      reviewer: true,
      getState: () => state,
      getDefaults: () => defaults,
      apply: (preferences) => {
        state = preferences;
      },
      subscribe: vi.fn(),
      announce: vi.fn(),
      onError: vi.fn(),
      listen: () => vi.fn(),
      read: async () => ({
        revision: 1,
        preferences: {
          piBinaryPath: "/configured/pi",
          defaultPiModel: "provider/chosen-model",
        },
      }),
    });
    expect(state.piBinaryPath).toBe("/configured/pi");
    expect(state.defaultPiModel).toBe("provider/chosen-model");
  });
  it("hydrates before readiness, receives live changes, and leaves review-local fields intact", async () => {
    let state = {
      ...defaults,
      defaultCodexModel: "stale-review-model",
      workspacePreferencesByProject: { "/review": { mode: "duet" } },
      draft: "private review",
    };
    let callback: (value: AgentPreferencesSnapshot) => void = () => {};
    let resolve!: (snapshot: AgentPreferencesSnapshot) => void;
    const announce = vi.fn();
    const readiness = synchronizeAgentPreferences({
      reviewer: true,
      getState: () => state,
      getDefaults: () => defaults,
      apply: (preferences) => {
        state = { ...state, ...preferences };
      },
      subscribe: vi.fn(),
      read: () =>
        new Promise((done) => {
          resolve = done;
        }),
      announce,
      listen: (listener) => {
        callback = listener;
        return vi.fn();
      },
      onError: vi.fn(),
    });
    expect(state.defaultCodexModel).toBe("stale-review-model");
    resolve({
      revision: 1,
      preferences: { defaultAgent: "pi", piBinaryPath: "/configured/pi" },
    });
    await readiness;
    expect(state.defaultCodexModel).toBe("default");
    expect(state.defaultAgent).toBe("pi");
    expect(state.piBinaryPaths).toEqual(["/configured/pi"]);
    callback({
      revision: 2,
      preferences: {
        defaultCodexModel: "custom-codex",
        enabledProviders: { claude: false, codex: true, pi: true },
      },
    });
    expect(state.defaultCodexModel).toBe("custom-codex");
    expect(state.workspacePreferencesByProject).toEqual({
      "/review": { mode: "duet" },
    });
    expect(state.draft).toBe("private review");
    expect(announce).not.toHaveBeenCalled();
  });

  it("does not overwrite a live update with an older startup read", async () => {
    let state = { ...defaults };
    let callback: (value: AgentPreferencesSnapshot) => void = () => {};
    const ready = synchronizeAgentPreferences({
      reviewer: true,
      getState: () => state,
      getDefaults: () => defaults,
      apply: (preferences) => {
        state = preferences;
      },
      subscribe: vi.fn(),
      announce: vi.fn(),
      onError: vi.fn(),
      listen: (listener) => {
        callback = listener;
        return vi.fn();
      },
      read: async () => {
        callback({ revision: 2, preferences: { defaultPiModel: "newer" } });
        return { revision: 1, preferences: { defaultPiModel: "older" } };
      },
    });
    await ready;
    expect(state.defaultPiModel).toBe("newer");
  });

  it("fails startup visibly when canonical preferences cannot be read", async () => {
    const unlisten = vi.fn();
    const apply = vi.fn();
    await expect(
      synchronizeAgentPreferences({
        reviewer: true,
        getState: () => defaults,
        getDefaults: () => defaults,
        apply,
        subscribe: vi.fn(),
        announce: vi.fn(),
        onError: vi.fn(),
        listen: () => unlisten,
        read: async () => {
          throw new Error("Settings unavailable");
        },
      }),
    ).rejects.toThrow("Could not load application agent preferences");
    expect(unlisten).toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("announces author settings after persistence and ignores project-only changes", async () => {
    let state = { ...defaults, privateLayout: 1 };
    let callback = () => {};
    const announce = vi.fn().mockResolvedValue(undefined);
    const stop = await synchronizeAgentPreferences({
      reviewer: false,
      getState: () => state,
      getDefaults: () => defaults,
      apply: vi.fn(),
      subscribe: (listener) => {
        callback = listener;
        return vi.fn();
      },
      announce,
      read: vi.fn(),
      listen: vi.fn(),
      onError: vi.fn(),
    });
    state = { ...state, privateLayout: 2 };
    callback();
    await Promise.resolve();
    expect(announce).not.toHaveBeenCalled();
    state = { ...state, defaultPiModel: "changed" };
    callback();
    expect(announce).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(announce).toHaveBeenCalledTimes(1);
    stop();
  });
});
