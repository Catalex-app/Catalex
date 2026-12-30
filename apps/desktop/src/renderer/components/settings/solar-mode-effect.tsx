import { useEffect } from "react";
import { type SolarModeLevel, useSettingsStore } from "@/stores/settings-store";

const SETTINGS_CHANNEL = "catalex-settings";

type SettingsChannelMessage = {
  type: "solar-mode-preview";
  level: SolarModeLevel;
};

function broadcastSettingsMessage(message: SettingsChannelMessage) {
  if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;

  const channel = new BroadcastChannel(SETTINGS_CHANNEL);
  channel.postMessage(message);
  channel.close();
}

// Explicit reconciliation for callers that write localStorage directly.
// Ordinary persisted controls already notify other windows via storage.
export function broadcastSettingsChanged() {
  void useSettingsStore.persist.rehydrate();
  broadcastSolarModePreview(useSettingsStore.getState().solarModeLevel);
}

export function saveSolarModeLevel(level: SolarModeLevel) {
  const settings = useSettingsStore.getState();
  settings.setSolarModeLevel(level);
  // A same-value commit has no storage event to clear a transient preview.
  if (level === settings.solarModeLevel) broadcastSolarModePreview(level);
}

export function broadcastSolarModePreview(level: SolarModeLevel) {
  broadcastSettingsMessage({
    type: "solar-mode-preview",
    level,
  });
}

function solarModeOpacity(level: SolarModeLevel) {
  return Number((level * 0.06).toFixed(2));
}

// Match the body overlay's multiply blend on the transition snapshots.
export function solarModeFilterMatrix(level: SolarModeLevel): string {
  const alpha = solarModeOpacity(level);
  const r = 1 - alpha * (1 - 244 / 255);
  const g = 1 - alpha * (1 - 198 / 255);
  const b = 1 - alpha * (1 - 126 / 255);
  return `${r} 0 0 0 0  0 ${g} 0 0 0  0 0 ${b} 0 0  0 0 0 1 0`;
}

export function applySolarModeLevel(level: SolarModeLevel) {
  document.documentElement.classList.toggle("solar-mode", level > 0);
  document.documentElement.style.setProperty(
    "--solar-mode-opacity",
    String(solarModeOpacity(level)),
  );
  document
    .getElementById("catalex-solar-mode-matrix")
    ?.setAttribute("values", solarModeFilterMatrix(level));
}

export function SolarModeEffect() {
  const solarModeLevel = useSettingsStore((s) => s.solarModeLevel);

  useEffect(() => {
    applySolarModeLevel(solarModeLevel);
    return () => {
      document.documentElement.classList.remove("solar-mode");
      document.documentElement.style.removeProperty("--solar-mode-opacity");
    };
  }, [solarModeLevel]);

  useEffect(() => {
    const channel =
      "BroadcastChannel" in window
        ? new BroadcastChannel(SETTINGS_CHANNEL)
        : null;
    if (channel) {
      channel.onmessage = (event: MessageEvent<SettingsChannelMessage>) => {
        if (
          typeof event.data === "object" &&
          event.data?.type === "solar-mode-preview"
        ) {
          applySolarModeLevel(event.data.level);
        }
      };
    }

    return () => {
      channel?.close();
    };
  }, []);

  return (
    <svg
      aria-hidden="true"
      width={0}
      height={0}
      className="pointer-events-none fixed"
    >
      <defs>
        <filter
          id="catalex-solar-mode-filter"
          colorInterpolationFilters="sRGB"
          x="0%"
          y="0%"
          width="100%"
          height="100%"
        >
          <feColorMatrix
            id="catalex-solar-mode-matrix"
            type="matrix"
            values={solarModeFilterMatrix(solarModeLevel)}
          />
        </filter>
      </defs>
    </svg>
  );
}
