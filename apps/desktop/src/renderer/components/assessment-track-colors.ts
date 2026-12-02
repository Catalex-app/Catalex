// Hand-tuned stops. Green sits one step below the top, because the highest
// value is rarely given; the top goes on to a deeper emerald.
const scaleTrackStops = [
  "oklch(63.7% 0.237 25.331)",
  "oklch(70.5% 0.213 47.604)",
  "oklch(76.9% 0.188 70.08)",
  "oklch(72.3% 0.219 149.579)",
  "oklch(59.6% 0.145 163.2)",
] as const;

export function scaleTrackColor(index: number, count: number) {
  const position =
    (index / Math.max(1, count - 1)) * (scaleTrackStops.length - 1);
  const lower = Math.floor(position);
  if (position === lower) return scaleTrackStops[lower];
  return `color-mix(in oklab, ${scaleTrackStops[lower]} ${(1 - (position - lower)) * 100}%, ${scaleTrackStops[lower + 1]})`;
}
