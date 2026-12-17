// Run the two independent, directly runnable PR checks as one release journey.
await import("./smoke.mjs");
await import("./profile-persistence-smoke.mjs");
