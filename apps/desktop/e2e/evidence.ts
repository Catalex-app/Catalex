import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Locator, Page } from "@playwright/test";

type EvidenceOptions = Parameters<Page["screenshot"]>[0] & { path: string };

export async function saveEvidence(
  target: Page | Locator,
  pathOrOptions: string | EvidenceOptions,
) {
  if (process.env.CATALEX_SAVE_SHOTS !== "1") return;
  const options =
    typeof pathOrOptions === "string" ? { path: pathOrOptions } : pathOrOptions;
  await mkdir(dirname(options.path), { recursive: true });
  return target.screenshot(options);
}
