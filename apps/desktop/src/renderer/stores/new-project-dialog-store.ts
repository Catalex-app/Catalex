import { create } from "zustand";

export type NewProjectMode = "folder" | "overleaf" | "blank" | "git";

interface NewProjectDialogState {
  open: boolean;
  /** Changes on every request, so the dialog starts from a clean form. */
  request: number;
  mode: NewProjectMode;
  folder: string | null;
  /** A project is being created or opened; new requests wait for it. */
  busy: boolean;
  show: (mode?: NewProjectMode, folder?: string) => void;
  close: () => void;
}

/** One popup serves Welcome, folder drops, and the File menu. */
export const useNewProjectDialogStore = create<NewProjectDialogState>(
  (set) => ({
    open: false,
    request: 0,
    mode: "folder",
    folder: null,
    busy: false,
    show: (mode = "folder", folder) =>
      set((state) =>
        state.busy
          ? state
          : {
              open: true,
              request: state.request + 1,
              mode,
              folder: folder ?? null,
            },
      ),
    close: () => set({ open: false }),
  }),
);
