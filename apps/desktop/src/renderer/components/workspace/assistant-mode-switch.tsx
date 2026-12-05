import { ButtonGroup } from "@/components/ui/button-group";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { WORKSPACE_MODES } from "@/lib/ui-theme";
import type { WorkspaceMode } from "@/lib/workspace-mode";

export type WorkspaceAssistantMode = WorkspaceMode;

export function AssistantModeSwitch<
  Mode extends string = WorkspaceAssistantMode,
>({
  assistantMode,
  disabled,
  onAssistantModeChange,
  options,
}: {
  assistantMode: Mode;
  disabled?: boolean | Mode;
  onAssistantModeChange?: (mode: Mode) => void;
  options?: readonly { id: Mode; label: string; description?: string }[];
}) {
  return (
    <ButtonGroup
      role="tablist"
      aria-label="Workspace assistant mode"
      data-active-mode={assistantMode}
      className="assistant-mode-switch grid w-full grid-cols-2"
    >
      {(options ?? WORKSPACE_MODES).map((option) => {
        const isActive = assistantMode === option.id;
        const description =
          "description" in option ? option.description : undefined;

        const tab = (
          <button
            key={option.id}
            title={description}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={disabled === true || disabled === option.id}
            data-assistant-mode-option={option.id}
            className={cn(
              "assistant-mode-tab flex h-7 w-full items-center justify-center rounded-md px-3 font-medium text-xs",
              disabled === option.id && "opacity-50",
              isActive
                ? `assistant-mode-tab--${option.id} bg-background text-foreground shadow-sm`
                : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
            )}
            onClick={() => onAssistantModeChange?.(option.id as Mode)}
          >
            <span>{option.label}</span>
          </button>
        );
        return disabled === option.id ? (
          <Hint key={option.id} content={description}>
            {tab}
          </Hint>
        ) : (
          tab
        );
      })}
    </ButtonGroup>
  );
}
