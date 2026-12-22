import type { ReactNode } from "react";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import { SettingsSwitch } from "./settings-switch";

export interface AgentToolOption {
  name: string;
  description?: string;
}

export function AgentToolsGroup({
  titleAction,
  headerRows,
  mcpEnabled,
  tools,
  enabledTools,
  disabled = false,
  exposeRowId,
  toolRowIdPrefix = "tool",
  emptyText = "No tools discovered yet.",
  onToggleMcp,
  onToggleTool,
  footer,
}: {
  titleAction?: ReactNode;
  headerRows?: ReactNode;
  mcpEnabled: boolean;
  tools: readonly AgentToolOption[];
  enabledTools: readonly string[];
  disabled?: boolean;
  exposeRowId?: string;
  toolRowIdPrefix?: string;
  emptyText?: string;
  onToggleMcp: (enabled: boolean) => void;
  onToggleTool: (name: string, enabled: boolean) => void;
  footer?: ReactNode;
}) {
  return (
    <SettingsGroup title="Agent Tools (MCP)" titleAction={titleAction}>
      {headerRows}
      <SettingsRow
        id={exposeRowId}
        title="Expose tools to agents"
        contentClassName="font-sans"
      >
        <SettingsSwitch
          label="Expose tools to agents"
          checked={mcpEnabled}
          disabled={disabled}
          onCheckedChange={onToggleMcp}
        />
      </SettingsRow>
      {tools.length === 0 && (
        <p className="py-2 text-muted-foreground text-xs">{emptyText}</p>
      )}
      {tools.length > 0 && (
        <div className="border-border/45 border-t [&_[data-settings-row-id]]:sm:grid-cols-[minmax(0,1fr)_auto]">
          {tools.map((tool) => (
            <SettingsRow
              key={tool.name}
              id={`${toolRowIdPrefix}-${tool.name}`}
              title=""
              titleAction={
                <div className="min-w-0 font-sans">
                  <div className="text-foreground text-sm">{tool.name}</div>
                  {tool.description && (
                    <p
                      className="line-clamp-2 text-muted-foreground text-xs"
                      title={tool.description}
                    >
                      {tool.description}
                    </p>
                  )}
                </div>
              }
              contentClassName="font-sans"
            >
              <SettingsSwitch
                label={tool.name}
                checked={enabledTools.includes(tool.name)}
                disabled={disabled || !mcpEnabled}
                onCheckedChange={(next) => onToggleTool(tool.name, next)}
              />
            </SettingsRow>
          ))}
        </div>
      )}
      {footer}
    </SettingsGroup>
  );
}
