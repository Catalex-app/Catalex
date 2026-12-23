import { SettingsEmptyState } from "./settings-primitives";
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
    <SettingsGroup title="Agent tools (MCP)" titleAction={titleAction}>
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
        <SettingsEmptyState>{emptyText}</SettingsEmptyState>
      )}
      {tools.length > 0 && (
        <div className="border-border/45 border-t">
          {tools.map((tool) => (
            <SettingsRow
              key={tool.name}
              id={`${toolRowIdPrefix}-${tool.name}`}
              title={tool.name}
              className="[&>div:first-child]:flex-1"
              description={
                tool.description && (
                  <p className="line-clamp-2" title={tool.description}>
                    {tool.description}
                  </p>
                )
              }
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
