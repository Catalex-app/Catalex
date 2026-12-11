import {
  selectAgentPreferences,
  type AgentPreferences,
  type AgentPreferencesSnapshot,
} from "../../agent-preferences";

interface SyncOptions {
  reviewer: boolean;
  getState: () => AgentPreferences;
  getDefaults: () => AgentPreferences;
  apply: (preferences: AgentPreferences) => void;
  subscribe: (listener: () => void) => () => void;
  read: () => Promise<AgentPreferencesSnapshot>;
  announce: () => Promise<unknown>;
  listen: (
    callback: (snapshot: AgentPreferencesSnapshot) => void,
  ) => () => void;
  onError: (error: unknown) => void;
}

export async function synchronizeAgentPreferences(options: SyncOptions) {
  if (!options.reviewer) {
    let fingerprint = JSON.stringify(
      selectAgentPreferences(options.getState()),
    );
    let scheduled = false;
    let active = true;
    const unsubscribe = options.subscribe(() => {
      const next = JSON.stringify(selectAgentPreferences(options.getState()));
      if (fingerprint === next) return;
      fingerprint = next;
      if (scheduled) return;
      scheduled = true;
      // Zustand publishes state before persisting it. Read the canonical value
      // after the synchronous persistence write has completed.
      queueMicrotask(() => {
        scheduled = false;
        if (active) void options.announce().catch(options.onError);
      });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }

  const defaults = selectAgentPreferences(
    options.getDefaults(),
  ) as AgentPreferences;
  let revision = -1;
  const apply = (snapshot: AgentPreferencesSnapshot) => {
    if (
      !snapshot ||
      !Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision < 0
    )
      throw new Error("Invalid shared agent preferences snapshot.");
    if (snapshot.revision <= revision) return;
    const preferences = selectAgentPreferences(snapshot.preferences);
    const merged = { ...defaults, ...preferences };
    // Preserve legacy single Pi paths when the canonical settings have not yet
    // persisted their newer list fields. Do not borrow a review-local path.
    if (
      !Object.prototype.hasOwnProperty.call(preferences, "piBinaryPaths") &&
      merged.piBinaryPath
    )
      merged.piBinaryPaths = [merged.piBinaryPath];
    if (
      !Object.prototype.hasOwnProperty.call(
        preferences,
        "piConfigDirectories",
      ) &&
      merged.piConfigDirectory
    )
      merged.piConfigDirectories = [merged.piConfigDirectory];
    options.apply(merged);
    revision = snapshot.revision;
  };
  const unlisten = options.listen((snapshot) => {
    try {
      apply(snapshot);
    } catch (error) {
      options.onError(error);
    }
  });
  try {
    apply(await options.read());
  } catch (error) {
    unlisten();
    throw new Error(
      `Could not load application agent preferences: ${String(error)}`,
    );
  }
  return unlisten;
}
