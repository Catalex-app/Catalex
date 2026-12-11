import {
  selectAgentPreferences,
  type AgentPreferencesSnapshot,
} from "../agent-preferences";

/** Existing default-session localStorage stays canonical. This is a read-only
 * projection for other Chromium partitions, not a new settings/profile store. */
export class GlobalAgentPreferences {
  private sequence = 0;
  private fingerprint: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readCanonical: () => Promise<string | null>,
    private publish: (snapshot: AgentPreferencesSnapshot) => void,
  ) {}

  read(): Promise<AgentPreferencesSnapshot> {
    const next = this.queue
      .catch(() => {})
      .then(async () => {
        const raw = await this.readCanonical();
        const saved: unknown = raw === null ? { state: {} } : JSON.parse(raw);
        if (
          !saved ||
          typeof saved !== "object" ||
          Array.isArray(saved) ||
          !("state" in saved) ||
          !saved.state ||
          typeof saved.state !== "object" ||
          Array.isArray(saved.state)
        )
          throw new Error(
            "Saved application agent preferences could not be read.",
          );
        const preferences = selectAgentPreferences(saved.state);
        const fingerprint = JSON.stringify(preferences);
        const changed = fingerprint !== this.fingerprint;
        if (changed) {
          this.fingerprint = fingerprint;
          this.sequence += 1;
        }
        const snapshot = { revision: this.sequence, preferences };
        if (changed) this.publish(snapshot);
        return snapshot;
      });
    this.queue = next;
    return next;
  }
}
