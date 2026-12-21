import { createPanelStore } from "@/lib/panel-window-runtime";

const create = createPanelStore("historyWorkspace");

export const useHistoryWorkspaceStore = create<{
  isOpen: boolean;
  setOpen: (open: boolean) => void;
}>((set) => ({
  isOpen: false,
  setOpen: (isOpen) => set({ isOpen }),
}));
