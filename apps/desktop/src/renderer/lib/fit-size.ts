/**
 * The whole pixels of an element's inner width or height that content can
 * fill without overflowing. Panels sized by share often have a fractional
 * size, which clientWidth and clientHeight round up; content fitted to that
 * value is a fraction too large and brings up a scrollbar.
 */
function fitClientSize(client: number, offset: number, actual: number) {
  const shortfall = offset - actual;
  // A larger difference means a transform, where layout size still applies.
  return client - (shortfall > 0 && shortfall < 1 ? 1 : 0);
}

export function fitClientWidth(element: HTMLElement) {
  return fitClientSize(
    element.clientWidth,
    element.offsetWidth,
    element.getBoundingClientRect().width,
  );
}

export function fitClientHeight(element: HTMLElement) {
  return fitClientSize(
    element.clientHeight,
    element.offsetHeight,
    element.getBoundingClientRect().height,
  );
}
