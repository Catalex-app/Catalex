const scaleTrackStops = [
  "oklch(63.7% 0.237 25.331)",
  "oklch(76.9% 0.188 70.08)",
  "oklch(72.3% 0.219 149.579)",
] as const;

export function scaleTrackColor(index: number, count: number) {
  const position = (index / Math.max(1, count - 1)) * 2;
  const lower = Math.floor(position);
  if (position === lower) return scaleTrackStops[lower];
  return `color-mix(in oklch shorter hue, ${scaleTrackStops[lower]} ${(1 - (position - lower)) * 100}%, ${scaleTrackStops[lower + 1]})`;
}
