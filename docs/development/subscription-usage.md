# Subscription usage

1. Show the last good numbers immediately. Keep the rows in place during a read and after a failure. Show “Updating…” beside Refresh while updating stale numbers.
2. When a reply finishes, check that provider.
3. When the picker opens or its provider changes, check the selected provider.
4. When a window regains focus, check enabled providers.
5. Refresh requests an immediate read. Repeated manual reads have a 30-second cooldown.
6. Check enabled providers once shortly after launch.

`apps/desktop/backend/src/subscription_usage.rs` owns the in-memory cache and refresh policy. Automatic checks read only missing numbers or numbers older than five minutes. Concurrent requests share a read across windows. Antigravity uses a separate entry per binary path and a 25-second timeout. Nothing polls or writes usage to disk.

The renderer's `stores/subscription-usage-store.ts` consumes the `subscription_usage` reply and the `subscription-usage-updated` broadcast. A revision prevents a late reply from overwriting a newer event.

Whether a provider reports usage is the `usage` flag in `HARNESSES` (`apps/desktop/src/renderer/lib/agent-harness.ts`): `false` hides the section and makes no reads. For a provider with `usage: true`, register its reader in the provider match in `subscription_usage.rs`; a flagged provider without a reader shows the normal unavailable state. Keep parsing in the provider module, return only quota fields, and treat empty results as unavailable. If the response has a new shape, map it to rows in `lib/subscription-usage.ts`. The triggers stay the same.
