/**
 * The whole pixels of an element's inner width that content can fill without
 * overflowing. Panels sized by share often have a fractional width, which
 * clientWidth rounds up; content fitted to that value is a fraction too wide
 * and brings up a scrollbar.
 */
export function fitClientWidth(element: HTMLElement) {
  const shortfall = element.offsetWidth - element.getBoundingClientRect().width;
  // A larger difference means a transform, where layout width still applies.
  return element.clientWidth - (shortfall > 0 && shortfall < 1 ? 1 : 0);
}
