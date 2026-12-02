// Hand-tuned stops: the fourth one is a muted green so the blend skips lime.
const scaleTrackStops = [
  "oklch(63.7% 0.237 25.331)",
  "oklch(70.5% 0.213 47.604)",
  "oklch(76.9% 0.188 70.08)",
  "oklch(72% 0.14 122)",
  "oklch(72.3% 0.219 149.579)",
] as const;

export function scaleTrackColor(index: number, count: number) {
  const position =
    (index / Math.max(1, count - 1)) * (scaleTrackStops.length - 1);
  const lower = Math.floor(position);
  if (position === lower) return scaleTrackStops[lower];
  return `color-mix(in oklch shorter hue, ${scaleTrackStops[lower]} ${(1 - (position - lower)) * 100}%, ${scaleTrackStops[lower + 1]})`;
}
