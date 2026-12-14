import { createContext, useContext } from "react";

// Observers that publish geometry to React only need the settled pane sizes.
export const SidebarMotion = createContext(false);
export function useSidebarMotion() {
  return useContext(SidebarMotion);
}
