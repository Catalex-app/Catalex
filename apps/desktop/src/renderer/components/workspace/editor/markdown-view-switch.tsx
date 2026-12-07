import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { CodeIcon, EyeIcon } from "lucide-react";
import { useEditorStatisticsOverflow } from "./use-editor-statistics-overflow";
import { WorkspaceContentSwitch } from "../workspace-shell";

export type MarkdownView = { preview: boolean; toggle: () => void };

const views = [
  { value: "source", label: "Source", icon: CodeIcon },
  { value: "preview", label: "Preview", icon: EyeIcon },
] as const;
const workspaceView = { assistantMode: "artisan", chatLayout: "drawer" };

export function useMarkdownViewSwitch(showFind: boolean, view?: MarkdownView) {
  // Reserve the preview's theme (112), export (28), and gap (4) in both views.
  const overflow = useEditorStatisticsOverflow(showFind, view ? 144 : 0);
  const { leadingRef, leadingInOverflow } = overflow;
  return {
    ...overflow,
    viewSwitch: view && (
      <div
        ref={leadingRef}
        className={leadingInOverflow ? "invisible absolute" : "shrink-0"}
      >
        <WorkspaceContentSwitch
          options={views}
          selected={view.preview ? "preview" : "source"}
          onChange={(next) => {
            if ((next === "preview") !== view.preview) view.toggle();
          }}
          label="Markdown view"
          workspaceView={workspaceView}
        />
      </div>
    ),
    viewMenu: view && leadingInOverflow && (
      <DropdownMenuItem onSelect={view.toggle}>
        {view.preview ? "Show source" : "Show preview"}
      </DropdownMenuItem>
    ),
  };
}
