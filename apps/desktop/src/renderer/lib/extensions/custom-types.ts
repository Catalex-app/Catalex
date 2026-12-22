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
export type ExtensionRole = "welcome" | "author" | "reviewer";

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
  roles: ExtensionRole[];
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
export interface DiscoveredTool {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface InstalledExtensionSummary {
  id: string;
  enabled: boolean;
  installRevision: string;
  configRevision: number;
  installedDigest: string;
  trustedDigest: string;
  trustedMcpSignature: string | null;
  installedAt: string;
  sourcePathHint: string;
  mcpEnabled: boolean;
  enabledTools: string[];
  discoveredTools: DiscoveredTool[];
  lastError?: string | null;
  lastStderr?: string | null;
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
  resetsAgentTools: boolean;
  retainedSecretKeys: string[];
  removedSecretKeys: string[];
  expectedPreviousRevision: string | null;
  baselineTampered: boolean;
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

export interface StarterTemplateInfo {
  id: "declarative" | "mcp-node";
  label: string;
}
export interface AuthoringInfo {
  sdkDir: string;
  agentsGuidePath: string;
  schemaPath: string;
  cliCheckCommand: string;
  templates: StarterTemplateInfo[];
  agentPrompt: string;
}
export interface ExportStarterResult {
  destinationDir: string;
  manifestPath: string;
}

export interface SidebarActionResultItem {
  title: string;
  subtitle?: string;
  badge?: string;
  copyText?: string;
  url?: string;
}
export interface SidebarActionResult {
  status?: string;
  text?: string;
  items?: SidebarActionResultItem[];
  totalItems?: number;
}

export function isSafeHttpsUrl(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^https:\/\/[^/?#]/.test(value) ||
    /[\s\p{Cc}\\]/u.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function boundedString(value: unknown, limit: number) {
  if (typeof value !== "string") return undefined;
  return Array.from(value.slice(0, limit * 2))
    .slice(0, limit)
    .join("");
}

const SIDEBAR_MAX_ITEMS = 50;

export function parseSidebarActionResult(raw: unknown): SidebarActionResult {
  const result: SidebarActionResult = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const { status, text, items } = raw as Record<string, unknown>;
    result.status = boundedString(status, 120);
    if (typeof text === "string" && text.trim()) {
      result.text = boundedString(text, 1000);
      if (result.text !== text) result.text += "…";
    }
    if (Array.isArray(items)) {
      result.items = [];
      let total = 0;
      for (const item of items) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const title = boundedString(item.title, 120);
        if (!title?.trim()) continue;
        total++;
        if (total > SIDEBAR_MAX_ITEMS) continue;
        result.items.push({
          title,
          subtitle: boundedString(item.subtitle, 200),
          badge: boundedString(item.badge, 32),
          copyText:
            typeof item.copyText === "string" && item.copyText.length > 0
              ? item.copyText
              : undefined,
          url:
            isSafeHttpsUrl(item.url) &&
            item.url.length <= 4096 &&
            Array.from(item.url).length <= 2048
              ? item.url
              : undefined,
        });
      }
      if (total > SIDEBAR_MAX_ITEMS) result.totalItems = total;
    }
  }
  if (!result.status?.trim() && !result.text?.trim() && !result.items?.length)
    throw new Error("The tool returned no displayable result.");
  return result;
}
