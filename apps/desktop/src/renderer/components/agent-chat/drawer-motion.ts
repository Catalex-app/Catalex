export function workspaceMotionEnabled() {
  return (
    !document.hidden &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Call after the layer's motion styles have been committed. */
export function afterDrawerMotion(
  layer: Element | null | undefined,
  complete: () => void,
) {
  const animations = workspaceMotionEnabled()
    ? (layer?.getAnimations?.() ?? [])
    : [];
  if (animations.length === 0) {
    complete();
    return;
  }

  let stopped = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(fallback);
  };
  const finish = () => {
    if (stopped) return;
    stop();
    complete();
  };
  void Promise.allSettled(animations.map(({ finished }) => finished)).then(
    finish,
  );
  // A committed animation can still be pending its first browser frame.
  void Promise.allSettled(animations.map(({ ready }) => ready)).then(() => {
    if (stopped) return;
    const duration = Math.max(
      ...animations.map(({ effect }) => {
        const endTime = effect?.getComputedTiming().endTime;
        return typeof endTime === "number" ? endTime : 0;
      }),
    );
    fallback = setTimeout(finish, duration + 140);
  });
  return stop;
}
