import {
  BookOpenIcon,
  BookmarkIcon,
  CpuIcon,
  DatabaseIcon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderIcon,
  GlobeIcon,
  LayersIcon,
  LinkIcon,
  PuzzleIcon,
  SearchIcon,
  ShieldIcon,
  SparklesIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import type { ProjectRole } from "../../../project-role";

const icons = {
  puzzle: PuzzleIcon,
  "book-open": BookOpenIcon,
  globe: GlobeIcon,
  search: SearchIcon,
  terminal: TerminalIcon,
  sparkles: SparklesIcon,
  database: DatabaseIcon,
  "file-text": FileTextIcon,
  wrench: WrenchIcon,
  "flask-conical": FlaskConicalIcon,
  link: LinkIcon,
  bookmark: BookmarkIcon,
  shield: ShieldIcon,
  cpu: CpuIcon,
  layers: LayersIcon,
  folder: FolderIcon,
};
export function resolveExtensionIcon(icon?: string) {
  return icon && Object.prototype.hasOwnProperty.call(icons, icon)
    ? icons[icon as keyof typeof icons]
    : PuzzleIcon;
}

export type SettingFieldDef = {
  id: string;
  label: string;
  description?: string;
} & (
  | { type: "boolean"; default?: boolean }
  | { type: "string"; default?: string }
  | { type: "number"; default?: number; min?: number; max?: number }
  | { type: "select"; default?: string; options: string[] }
  | { type: "secret" }
);
export type SidebarAction =
  | { type: "open_settings" }
  | { type: "copy_text"; text: string }
  | { type: "open_url"; url: string }
  | { type: "mcp_tool"; tool: string; arguments: Record<string, unknown> };
export type SidebarItem =
  | { type: "status"; label: string; value: string }
  | { type: "action"; label: string; action: SidebarAction };

export interface ExtensionManifest {
  $schema?: string;
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  icon?: keyof typeof icons;
  roles: ProjectRole[];
  settings: SettingFieldDef[];
  sidebar?: { title?: string; defaultHeight: number; items: SidebarItem[] };
  mcp?: {
    command: string;
    args: string[];
    env: Record<string, string>;
    promptRule?: string;
    timeoutSeconds: number;
  };
}
export interface InstalledExtensionSummary {
  id: string;
  enabled: boolean;
  installedDigest: string;
  trustedDigest: string;
  trustedMcpSignature: string | null;
  installedAt: string;
  sourcePathHint: string;
  mcpEnabled: boolean;
  enabledTools: string[];
  discoveredTools: { name: string; description: string }[];
  manifest: ExtensionManifest | null;
  status: "installed" | "tampered" | "error";
  trusted: boolean;
  error: string | null;
}
export interface ExtensionList {
  extensions: InstalledExtensionSummary[];
  sidebarOrder: Record<ProjectRole, string[]>;
}
export interface ExtensionSettings {
  values: Record<string, unknown>;
  secretKeysSet: string[];
}
export interface DraftPreview {
  valid: boolean;
  diagnostics: { severity: string; field: string; message: string }[];
  manifest: ExtensionManifest | null;
  digest: string | null;
  capabilities: string[];
  diff: {
    added: number;
    removed: number;
    modified: number;
    unchanged: number;
    truncated: boolean;
    files: {
      path: string;
      change: "added" | "modified" | "removed";
      oldBytes: number;
      newBytes: number;
      unifiedDiff: string | null;
    }[];
  };
  isUpdate: boolean;
}

export function isActiveExtension(
  extension: InstalledExtensionSummary,
): extension is InstalledExtensionSummary & { manifest: ExtensionManifest } {
  return (
    extension.enabled &&
    extension.trusted &&
    extension.status === "installed" &&
    !!extension.manifest
  );
}
