export function skippedVersions(
  settings?: {
    skippedUpdateVersions?: unknown;
    skippedUpdateVersion?: unknown;
  } | null,
): string[] {
  const versions = Array.isArray(settings?.skippedUpdateVersions)
    ? settings.skippedUpdateVersions
    : [settings?.skippedUpdateVersion];
  return [
    ...new Set(
      versions.filter(
        (v): v is string => typeof v === "string" && v.length > 0,
      ),
    ),
  ];
}

export interface ReleaseUpdate {
  mode: "manual" | "automatic";
  version: string;
  body?: string;
  releaseUrl: string;
}

export type UpdateCheckResult =
  | ReleaseUpdate
  | { unavailable: true; message: string }
  | null;

export interface UpdateSnapshot {
  revision: number;
  status: "idle" | "ready" | "error" | "unavailable";
  download?: { percent: number; quiet: boolean } | "downloaded";
  downloadError?: string;
  update: ReleaseUpdate | null;
  checking: boolean;
  message?: string;
}
