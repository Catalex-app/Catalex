import { invoke } from "@/lib/desktop/core";
import type { ChatProvider } from "@/stores/settings-store";

export interface SubscriptionWindow {
  id: string;
  label: string;
  group?: string;
  remainingPercent: number | null;
  remainingText: string;
  resetsAt: string | null;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resetDate(value: unknown): string | null {
  const date =
    typeof value === "number"
      ? new Date(value * 1000)
      : typeof value === "string"
        ? new Date(value)
        : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function durationLabel(minutes: unknown, fallback: string): string {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0)
    return fallback;
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

export function subscriptionWindows(
  provider: ChatProvider,
  value: unknown,
): SubscriptionWindow[] {
  const response = record(value);
  const windows: SubscriptionWindow[] = [];
  const add = (id: string, label: string, used: unknown, reset: unknown) => {
    if (typeof used !== "number" || !Number.isFinite(used)) return;
    const remainingPercent = 100 - Math.min(100, Math.max(0, used));
    windows.push({
      id,
      label,
      remainingPercent,
      remainingText: `${Math.round(remainingPercent)}% left`,
      resetsAt: resetDate(reset),
    });
  };
  if (provider === "antigravity") {
    if (!Array.isArray(response.groups)) return [];
    for (const [index, entry] of response.groups.entries()) {
      const group = record(entry);
      if (typeof group.name !== "string" || !Array.isArray(group.buckets))
        return [];
      for (const [position, item] of group.buckets.entries()) {
        const bucket = record(item);
        if (typeof bucket.name !== "string") return [];
        const fraction = bucket.remaining_fraction;
        const amount = bucket.remaining_amount;
        const remainingPercent =
          typeof fraction === "number" && fraction >= 0 && fraction <= 1
            ? fraction * 100
            : null;
        const values = [];
        if (bucket.disabled === true) values.push("Disabled");
        if (remainingPercent !== null)
          values.push(
            `${remainingPercent.toLocaleString(undefined, {
              maximumFractionDigits: 10,
            })}%`,
          );
        if (typeof amount === "number" && Number.isFinite(amount))
          values.push(String(amount));
        windows.push({
          id: `${index}:${position}`,
          group: position === 0 ? group.name : undefined,
          label: bucket.name,
          remainingPercent,
          remainingText: values.join(" · ") || "Unavailable",
          resetsAt: resetDate(bucket.reset_time),
        });
      }
    }
  } else if (provider === "codex") {
    const buckets = Object.entries(record(response.rateLimitsByLimitId));
    if (!buckets.length) buckets.push(["codex", response.rateLimits]);
    for (const [id, value] of buckets) {
      const bucket = record(value);
      const prefix =
        buckets.length > 1
          ? `${typeof bucket.limitName === "string" ? bucket.limitName : id} · `
          : "";
      for (const key of ["primary", "secondary"]) {
        const window = record(bucket[key]);
        add(
          `${id}:${key}`,
          prefix +
            durationLabel(
              window.windowDurationMins,
              key === "primary" ? "Primary limit" : "Secondary limit",
            ),
          window.usedPercent,
          window.resetsAt,
        );
      }
    }
  } else if (response.rate_limits_available === true) {
    const labels: Record<string, string> = {
      five_hour: "5-hour",
      seven_day: "7-day",
      seven_day_opus: "7-day · Opus",
      seven_day_sonnet: "7-day · Sonnet",
      seven_day_oauth_apps: "7-day · OAuth apps",
    };
    for (const [id, value] of Object.entries(record(response.rate_limits))) {
      const window = record(value);
      add(
        id,
        labels[id] ?? id.replace(/_/g, " "),
        window.utilization,
        window.resets_at,
      );
    }
  }
  return windows;
}

const pending = new Map<string, Promise<SubscriptionWindow[]>>();

export function readSubscriptionUsage(
  provider: ChatProvider,
  binaryPath = "",
): Promise<SubscriptionWindow[]> {
  if (provider === "pi") return Promise.resolve([]);
  const key = provider === "antigravity" ? `agy:${binaryPath}` : provider;
  const existing = pending.get(key);
  if (existing) return existing;
  const command = `read_${provider}_subscription_usage`;
  const request = (
    provider === "antigravity"
      ? invoke<unknown>(command, { binaryPath })
      : invoke<unknown>(command)
  )
    .then((value) => subscriptionWindows(provider, value))
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
