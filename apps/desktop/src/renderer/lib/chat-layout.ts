export const CHAT_DRAWER_MAX_WIDTH = 860;
export const CHAT_DRAWER_HEIGHT_RATIO = 0.6;
export const CHAT_DRAWER_RESUME_HEIGHT_RATIO = 0.85;
export const CHAT_DRAWER_DISPLAY_CONTROL_HEIGHT = 24;

export function markdownDrawerHeightLimit(viewportHeight: number, rem: number) {
  const bottomInset = rem;
  const readingRoom = 3.25 * rem;
  return Math.max(0, Math.floor(viewportHeight - bottomInset - readingRoom));
}
