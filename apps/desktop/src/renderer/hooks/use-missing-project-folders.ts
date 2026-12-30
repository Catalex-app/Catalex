import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { invoke } from "@/lib/desktop/core";
import { useProjectStore } from "@/stores/project-store";

/**
 * Folders of listed projects that no longer exist, for example after being
 * renamed outside the app. Checked when the list changes and when the window
 * regains focus.
 */
export function useMissingProjectFolders() {
  const paths = useProjectStore(
    useShallow((state) => [
      ...new Set(state.recentProjects.map((project) => project.path)),
    ]),
  );
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let disposed = false;
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const folders = await invoke<string[]>("desktop:project:missing", {
          paths,
        });
        if (!disposed && current === revision && Array.isArray(folders))
          setMissing(new Set(folders));
      } catch {
        // Without the check, every project is treated as available.
        if (!disposed && current === revision) setMissing(new Set());
      }
    };
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    void refresh();
    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [paths]);
  return missing;
}
