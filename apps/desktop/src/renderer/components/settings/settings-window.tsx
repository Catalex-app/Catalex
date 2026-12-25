import { UpdateButton } from "@/components/update-button";
import { Toaster } from "@/components/ui/sonner";
import type { ProjectRole } from "../../../project-role";
import { PromptLibrarySettings } from "./prompt-library-settings";
import { ShortcutKeys } from "@/components/ui/kbd";
import { useUpdater } from "@/hooks/use-updater";
import {
  cliVersion,
  copyUpdateCommand,
  useAvailableCliUpdate,
  useCliUpdatesStore,
  type CliProvider,
} from "@/stores/cli-updates-store";
import { usePiSetupStore } from "@/stores/pi-setup-store";
import { usePiPathSettings } from "@/hooks/use-pi-path-settings";
import {
  findPiModel,
  piModelThinkingLevels,
  resolvePiThinkingLevel,
  piModelLabel,
  piModelValue,
} from "@/lib/pi-models";
import {
  ProviderPermissionSettings,
  ProviderSettings,
  ProviderSetupStatus,
  ProviderToggle,
} from "@/components/provider-toggle";
import { HARNESSES, PROVIDER_ORDER } from "@/lib/agent-harness";
import { antigravityDropdowns } from "@/lib/antigravity-models";
import { AgentEffortSlider } from "./agent-effort-slider";
import { SettingsSwitch } from "./settings-switch";
export { SettingsSwitch } from "./settings-switch";
import { useOnboardingStore } from "@/stores/onboarding-store";
import { ConferenceDeadlinePicker } from "./conference-deadline-picker";
import {
  SettingsDropdown,
  EDITOR_COLOR_SCHEME_OPTIONS,
  SOLAR_MODE_LABELS,
  SOLAR_MODE_OPTIONS,
  UI_THEME_OPTIONS,
  setWorkspaceModeTheme,
} from "./settings-dropdown";
export {
  SettingsDropdown,
  EDITOR_COLOR_SCHEME_OPTIONS,
} from "./settings-dropdown";
import { LatexInstallationControl } from "@/components/latex-installation";
import { StorageSettings } from "./storage-settings";
import { toast } from "sonner";
import { ExtensionsManage } from "./extensions-manage";
import { CustomExtensionSettings } from "./custom-extension-settings";
import {
  useCustomExtensionSync,
  useCustomExtensionsStore,
} from "@/stores/custom-extensions-store";
import { useZoteroStore } from "@/stores/zotero-store";
import {
  isActiveExtension,
  resolveExtensionIcon,
} from "@/lib/extensions/custom-types";
import {
  type BuiltinExtensionId,
  type ExtensionSettingsSection,
  customExtensionSectionId,
  parseCustomExtensionSectionId,
  isExtensionSettingsSection,
  EXTENSIONS_MANAGE_SECTION_ID,
} from "../../../builtin-extensions";
import {
  BUILTIN_EXTENSIONS,
  ensureAllExtensionStatusesLoaded,
  getBuiltinExtensionBySettingsSection,
  isExtensionGloballyEnabled,
  useEnabledExtensions,
  useExtensionSearchEntries,
} from "@/lib/extensions/registry";
import {
  SettingsGroup,
  SettingsRow,
  SettingsTabBar,
  PROJECT_ROLE_TABS,
} from "./settings-layout";
import { MarkdownThemeSwatch } from "@/components/workspace/preview/markdown-theme-swatch";
import {
  GITHUB_LIGHT_MARKDOWN_THEME_COLORS,
  GITHUB_DARK_MARKDOWN_THEME_COLORS,
} from "@/lib/markdown-theme-colors";
import { useAppZoomShortcuts } from "@/hooks/use-keyboard-shortcuts";
import {
  DEFAULT_APP_ZOOM,
  MIN_APP_ZOOM,
  MAX_APP_ZOOM,
  readStoredAppZoom,
  persistAppZoom,
  subscribeAppZoom,
  zoomInApp,
  zoomOutApp,
  resetAppZoom,
} from "@/lib/app-zoom";
import { listen } from "@/lib/desktop/event";
import { CustomModelSettings } from "./custom-model-settings";
import { useClaudeModels, useCodexModels } from "@/lib/use-agent-models";
import { formatCodexModelName, codexEffortLabel } from "@/lib/codex-models";
import { AGENT_EXECUTION_MODES } from "@/lib/agent-execution-mode";
import {
  BotMessageSquareIcon,
  CatIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon,
  HardDriveIcon,
  InfoIcon,
  KeyboardIcon,
  type LucideIcon,
  MinusIcon,
  PlusIcon,
  RefreshCwIcon,
  LoaderCircleIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
  SunIcon,
  BlocksIcon,
} from "lucide-react";
import { open } from "@/lib/desktop/dialog";
import { open as openExternal } from "@/lib/desktop/shell";
import { useAntigravitySetupStore } from "@/stores/antigravity-setup-store";
import { useAppTheme } from "@/lib/app-theme";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { invoke } from "@/lib/desktop/core";
import { Textarea } from "@/components/ui/textarea";
import { broadcastSettingsChanged } from "@/components/settings/solar-mode-effect";
import {
  AppearancePicker,
  EditorColorSchemePicker,
  SolarizeSlider,
  THEME_OPTIONS,
  type ThemeOption,
} from "./appearance-pickers";
export { THEME_OPTIONS } from "./appearance-pickers";
import {
  SettingsAction,
  SettingsHelpTip,
  SettingsIconAction,
  SettingsNotice,
  SettingsStatus,
  SettingsInput,
  SettingsInputAction,
  SettingsUtility,
} from "./settings-primitives";
import { Hint, TooltipProvider } from "@/components/ui/tooltip";
import { resolveAppVersion } from "@/lib/app-version";
import { DEFAULT_AGENT_MD } from "@/lib/default-agent-md";
import { DEFAULT_REVIEWER_AGENT_PROMPT } from "@/lib/default-reviewer-agent-prompt";
import { resolveCcfddlCatLabel } from "@/lib/ccfddl";
import { cn } from "@/lib/utils";
import { WORKSPACE_MODES } from "@/lib/ui-theme";
import {
  GITHUB_DARK_MARKDOWN_THEME_ID,
  GITHUB_LIGHT_MARKDOWN_THEME_ID,
  type InstalledMarkdownTheme,
  isBuiltInMarkdownTheme,
  listMarkdownThemes,
  markdownThemeFileName,
  markdownThemeLabel,
  resolveMarkdownThemeDirectory,
} from "@/lib/markdown-theme";
import {
  formatKeyboardShortcut,
  formatKeyboardShortcutParts,
  keyboardShortcutFromEvent,
  KEYBOARD_SHORTCUT_ACTIONS,
  KEYBOARD_SHORTCUT_GROUPS,
  getDefaultKeyboardShortcut,
  type KeyboardShortcutActionId,
  reconcileReenabledExtensionShortcuts,
  resolveKeyboardShortcut,
  validateKeyboardShortcut,
} from "@/lib/keyboard-shortcuts";
import {
  type CatCcfddlDeadlineSelection,
  type CatCountdownPrecision,
  type CatDisplayMode,
  type CatDisplayTimezone,
  type CatStaticDisplay,
  type CompilerBackend,
  type CompilerEngine,
  type CodexModelId,
  type CodexReasoningEffort,
  type DefaultAgent,
  type EditorColorScheme,
  type MarkdownMathEngine,
  type SolarModeLevel,
  useSettingsStore,
} from "@/stores/settings-store";
import {
  claudeModelLabel,
  claudeModelEfforts,
  findClaudeModel,
} from "@/lib/claude-models";
import { useClaudeSetupStore } from "@/stores/claude-setup-store";
import { useCodexSetupStore } from "@/stores/codex-setup-store";

type SettingsSection =
  | "appearance"
  | "cat"
  | "agent"
  | ExtensionSettingsSection
  | "keyboard"
  | "rendering"
  | "storage"
  | "about";

const EDITOR_FONT_SIZE_MIN = 8;
const EDITOR_FONT_SIZE_MAX = 22;
const EDITOR_FONT_SIZE_OPTIONS = Array.from(
  { length: EDITOR_FONT_SIZE_MAX - EDITOR_FONT_SIZE_MIN + 1 },
  (_, index) => {
    const value = EDITOR_FONT_SIZE_MIN + index;
    return { value: String(value), label: `${value}px` };
  },
);

interface SettingsNavSection {
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
}

function sectionGroups(
  extensions: SettingsNavSection[],
): Array<{ title: string; sections: SettingsNavSection[] }> {
  return [
    {
      title: "General",
      sections: [
        { id: "appearance", label: "Appearance", icon: SunIcon },
        { id: "cat", label: "Cat", icon: CatIcon },
        { id: "agent", label: "Agent", icon: BotMessageSquareIcon },
        { id: "rendering", label: "Documents", icon: FileTextIcon },
      ],
    },
    {
      title: "System",
      sections: [
        { id: "keyboard", label: "Hotkeys", icon: KeyboardIcon },
        { id: "storage", label: "Storage", icon: HardDriveIcon },
        { id: "about", label: "About", icon: InfoIcon },
      ],
    },
    {
      title: "Extensions",
      sections: [
        { id: EXTENSIONS_MANAGE_SECTION_ID, label: "Manage", icon: BlocksIcon },
        ...extensions,
      ],
    },
  ];
}

const BUILT_IN_MARKDOWN_THEME_OPTIONS: Array<{
  value: string;
  label: string;
}> = [
  {
    value: GITHUB_LIGHT_MARKDOWN_THEME_ID,
    label: "GitHub Light",
  },
  {
    value: GITHUB_DARK_MARKDOWN_THEME_ID,
    label: "GitHub Dark",
  },
];

function renderMarkdownThemeIcon(value: string) {
  if (value === GITHUB_LIGHT_MARKDOWN_THEME_ID)
    return <MarkdownThemeSwatch palette={GITHUB_LIGHT_MARKDOWN_THEME_COLORS} />;
  if (value === GITHUB_DARK_MARKDOWN_THEME_ID)
    return <MarkdownThemeSwatch palette={GITHUB_DARK_MARKDOWN_THEME_COLORS} />;
  return <MarkdownThemeSwatch key={value} path={value} />;
}

const MARKDOWN_MATH_ENGINE_OPTIONS: Array<{
  value: MarkdownMathEngine;
  label: string;
}> = [
  { value: "katex", label: "KaTeX (fast)" },
  { value: "mathjax", label: "MathJax (OpenReview)" },
];

export const COMPILER_OPTIONS: Array<{
  value: CompilerBackend;
  label: string;
}> = [
  { value: "latexmk", label: "LaTeXmk" },
  { value: "tectonic", label: "Tectonic" },
];

export const COMPILER_ENGINE_OPTIONS: Array<{
  value: CompilerEngine;
  label: string;
}> = [
  { value: "auto", label: "Auto" },
  { value: "pdflatex", label: "pdfLaTeX" },
  { value: "xelatex", label: "XeLaTeX" },
  { value: "lualatex", label: "LuaLaTeX" },
];

export const AGENT_OPTIONS = PROVIDER_ORDER.map((value) => ({
  value,
  label: HARNESSES[value].label,
}));

const FALLBACK_CODEX_MODEL_OPTIONS: Array<{
  value: CodexModelId;
  label: string;
}> = [
  { value: "default", label: "Provider default" },
  { value: "gpt-5.5", label: formatCodexModelName("gpt-5.5") },
  { value: "gpt-5.4", label: formatCodexModelName("gpt-5.4") },
  { value: "gpt-5.4-mini", label: formatCodexModelName("gpt-5.4-mini") },
  { value: "gpt-5.3-codex", label: formatCodexModelName("gpt-5.3-codex") },
  {
    value: "gpt-5.3-codex-spark",
    label: formatCodexModelName("gpt-5.3-codex-spark"),
  },
  { value: "gpt-5.2", label: formatCodexModelName("gpt-5.2") },
];

export const FALLBACK_CODEX_REASONING_OPTIONS: Array<{
  value: CodexReasoningEffort;
  label: string;
}> = [
  { value: "low", label: codexEffortLabel("low") },
  { value: "medium", label: codexEffortLabel("medium") },
  { value: "high", label: codexEffortLabel("high") },
  { value: "xhigh", label: codexEffortLabel("xhigh") },
];

const AGENT_MODE_OPTIONS = Object.values(AGENT_EXECUTION_MODES);

export const CAT_MODE_OPTIONS: Array<{
  value: CatDisplayMode;
  label: string;
}> = [
  { value: "static", label: "Static" },
  { value: "ccfddl", label: "CCFDDL" },
];

export const CAT_STATIC_OPTIONS: Array<{
  value: CatStaticDisplay;
  label: string;
}> = [
  { value: "bibilabu", label: "Bibilabu" },
  { value: "hakimi", label: "南北绿豆" },
  { value: "custom", label: "Custom" },
];

export const CAT_TIMEZONE_OPTIONS: Array<{
  value: CatDisplayTimezone;
  label: string;
}> = [
  { value: "local", label: "Local" },
  { value: "source", label: "Source" },
  { value: "utc", label: "UTC" },
];

export const CAT_COUNTDOWN_OPTIONS: Array<{
  value: CatCountdownPrecision;
  label: string;
}> = [
  { value: "dh", label: "d/h" },
  { value: "dhm", label: "d/h/m" },
  { value: "dhms", label: "d/h/m/s" },
];

type SearchableSetting = {
  id: string;
  scrollRowId?: string;
  section: SettingsSection;
  label: string;
  valueLabel?: string;
  searchText: string[];
  searchOptions?: SearchableOption[];
};

type SearchableOption = {
  label: string;
  value: string;
};

type SearchMatch = {
  id: string;
  scrollRowId?: string;
  section: SettingsSection;
  label: string;
  valueLabel?: string;
  matchedOptionLabel?: string;
};

function getOptionLabel<T extends string | number>(
  options: Array<{ value: T; label: string }>,
  value: T,
) {
  return (
    options.find((option) => option.value === value)?.label ?? String(value)
  );
}

function getOptionSearchText<T extends string | number>(
  options: Array<{
    value: T;
    label: string;
    icon?: LucideIcon;
    labelClassName?: string;
  }>,
) {
  return options.flatMap((option) => {
    if (typeof option.value === "number" && !Number.isFinite(option.value)) {
      return [option.label];
    }
    return [option.label, String(option.value)];
  });
}

function getSearchOptions<T extends string | number>(
  options: Array<{
    value: T;
    label: string;
    icon?: LucideIcon;
    labelClassName?: string;
  }>,
): SearchableOption[] {
  return options
    .filter(
      (option) =>
        typeof option.value !== "number" || Number.isFinite(option.value),
    )
    .map((option) => ({
      label: option.label,
      value: String(option.value),
    }));
}

function ShortcutRecorder({
  actionId,
  binding,
  error,
  isRecording,
  label,
  onCancel,
  onCapture,
  onStart,
}: {
  actionId: KeyboardShortcutActionId;
  binding: string | null;
  error: string | null;
  isRecording: boolean;
  label: string;
  onCancel: () => void;
  onCapture: (
    actionId: KeyboardShortcutActionId,
    binding: string | null,
  ) => void;
  onStart: (actionId: KeyboardShortcutActionId) => void;
}) {
  const shortcutParts = formatKeyboardShortcutParts(binding);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!isRecording) return;
    event.preventDefault();
    event.stopPropagation();

    if (event.key === "Escape") {
      onCancel();
      return;
    }
    if (
      (event.key === "Backspace" || event.key === "Delete") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      onCapture(actionId, null);
      return;
    }

    const nextBinding = keyboardShortcutFromEvent(event.nativeEvent);
    if (nextBinding) onCapture(actionId, nextBinding);
  };

  return (
    <div className="ml-auto flex min-w-0 flex-col items-end gap-1">
      <button
        type="button"
        aria-label={
          isRecording
            ? `Recording ${label} shortcut`
            : `Change ${label} shortcut`
        }
        aria-pressed={isRecording}
        className={cn(
          "flex min-h-8 min-w-32 items-center justify-center gap-1 rounded-lg border px-2 transition-colors",
          isRecording
            ? "border-foreground bg-background"
            : "border-border/70 bg-background/70 hover:bg-background",
        )}
        data-shortcut-action={actionId}
        onBlur={() => {
          if (isRecording) onCancel();
        }}
        onClick={() => (isRecording ? onCancel() : onStart(actionId))}
        onKeyDown={handleKeyDown}
      >
        {isRecording ? (
          <span className="font-sans text-muted-foreground text-xs">
            Press shortcut…
          </span>
        ) : shortcutParts.length > 0 ? (
          <ShortcutKeys variant="keycap" keys={shortcutParts} />
        ) : (
          <span className="font-sans text-muted-foreground text-xs">
            Unassigned
          </span>
        )}
      </button>
      {error ? (
        <span className="max-w-64 text-right font-sans text-destructive text-xs">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function PickerRow({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      data-settings-row-id={id}
      className="scroll-mt-4 border-border/45 border-t pt-2.5 pb-3 first:border-t-0"
    >
      <div className="mb-3 font-normal text-foreground text-sm">{title}</div>
      {children}
    </div>
  );
}

export function EditorFontSizeDropdown({
  value,
  onValueChange,
}: {
  value: number;
  onValueChange: (value: number) => void;
}) {
  return (
    <SettingsDropdown
      technical
      ariaLabel="Editor font size"
      value={String(value)}
      options={EDITOR_FONT_SIZE_OPTIONS}
      onChange={(next) => onValueChange(Number(next))}
    />
  );
}

function HighlightedMatch({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;

  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIndex = lowerText.indexOf(lowerQuery);

  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      parts.push(text.slice(cursor, matchIndex));
    }
    const matchEnd = matchIndex + query.length;
    parts.push(
      <span className="font-medium text-sidebar-foreground" key={matchIndex}>
        {text.slice(matchIndex, matchEnd)}
      </span>,
    );
    cursor = matchEnd;
    matchIndex = lowerText.indexOf(lowerQuery, cursor);
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }

  return <>{parts}</>;
}

function SectionButton({
  section,
  active,
  searchQuery,
  matches,
  onClick,
  onMatchClick,
}: {
  section: SettingsNavSection;
  active: boolean;
  searchQuery: string;
  matches?: Array<{
    id: string;
    label: string;
    valueLabel?: string;
    matchedOptionLabel?: string;
  }>;
  onClick: () => void;
  onMatchClick?: (id: string) => void;
}) {
  const Icon = section.icon;
  return (
    <div>
      <button
        type="button"
        className={cn(
          "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors",
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-foreground hover:bg-sidebar-accent/60",
        )}
        onClick={onClick}
      >
        <Icon className="size-4 shrink-0" />
        <span className="truncate">
          <HighlightedMatch text={section.label} query={searchQuery} />
        </span>
      </button>
      {searchQuery && matches && matches.length > 0 ? (
        <div className="mt-1 space-y-0.5 pl-6">
          {matches.map((match) => (
            <button
              type="button"
              key={match.id}
              className="flex min-h-7 w-full min-w-0 items-center gap-1 rounded-md px-2 text-left text-muted-foreground text-xs transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
              onClick={() => onMatchClick?.(match.id)}
            >
              <span className="min-w-0 shrink-0 truncate">
                <HighlightedMatch text={match.label} query={searchQuery} />
              </span>
              {match.matchedOptionLabel || match.valueLabel ? (
                <span className="min-w-0 truncate text-muted-foreground/75">
                  <span aria-hidden="true">· </span>
                  {match.matchedOptionLabel ? (
                    <HighlightedMatch
                      text={match.matchedOptionLabel}
                      query={searchQuery}
                    />
                  ) : null}
                  {match.matchedOptionLabel && match.valueLabel ? (
                    <span aria-hidden="true"> / </span>
                  ) : null}
                  {match.valueLabel ? (
                    <HighlightedMatch
                      text={match.valueLabel}
                      query={searchQuery}
                    />
                  ) : null}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function formatDeadlinePreview(
  selection: CatCcfddlDeadlineSelection | null,
  timezone: CatDisplayTimezone,
) {
  if (!selection) return "No deadline selected";
  if (timezone === "source") {
    return `${selection.deadline} ${selection.sourceTimezone}`;
  }

  const date = new Date(selection.deadlineIso);
  const formatter = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone === "utc" ? "UTC" : undefined,
    timeZoneName: "short",
  });
  return formatter.format(date);
}

function resolveStaticCatText(
  display: CatStaticDisplay,
  customText: string,
): string {
  if (display === "hakimi") return "南北绿豆";
  if (display === "custom") return customText.trim() || "Bibilabu";
  return "Bibilabu";
}

export function AppZoomControl() {
  const zoom = useSyncExternalStore(subscribeAppZoom, readStoredAppZoom);
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changeZoom = async (action: () => Promise<number>) => {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch {
      setError("Could not change app zoom. Try again.");
    } finally {
      setPending(false);
      setDraft(null);
    }
  };
  const commitDraft = () => {
    if (draft === null || pending) return;
    const value = Number(draft.trim().replace(/%$/, ""));
    if (!draft.trim() || !Number.isFinite(value)) {
      setDraft(null);
      return;
    }
    void changeZoom(() => persistAppZoom(value / 100));
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2.5">
        <SettingsUtility
          disabled={pending || zoom === DEFAULT_APP_ZOOM}
          aria-label="Reset app zoom"
          onClick={() => void changeZoom(resetAppZoom)}
        >
          Reset
        </SettingsUtility>
        <Hint content="App zoom (50%–300%)">
          <div>
            <SettingsInput
              mono
              aria-label="App zoom level"
              inputMode="decimal"
              className="w-[116px] [&>div:last-child]:contents"
              inputClassName="ml-auto field-sizing-content w-auto min-w-[2ch] max-w-[5ch] flex-none px-0 text-center tabular-nums"
              value={draft ?? String(Math.round(zoom * 100))}
              disabled={pending}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commitDraft}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setDraft(null);
                }
              }}
              startActions={
                <SettingsInputAction
                  iconOnly
                  aria-label="Zoom out app"
                  disabled={pending || zoom <= MIN_APP_ZOOM}
                  onClick={() => void changeZoom(zoomOutApp)}
                >
                  <MinusIcon />
                </SettingsInputAction>
              }
              endActions={
                <>
                  <span
                    aria-hidden="true"
                    className="mr-auto font-mono text-sm"
                  >
                    {draft?.trimEnd().endsWith("%") ? null : "%"}
                  </span>
                  <SettingsInputAction
                    iconOnly
                    aria-label="Zoom in app"
                    disabled={pending || zoom >= MAX_APP_ZOOM}
                    onClick={() => void changeZoom(zoomInApp)}
                  >
                    <PlusIcon />
                  </SettingsInputAction>
                </>
              }
            />
          </div>
        </Hint>
      </div>
      {error && (
        <p role="alert" className="text-right text-destructive text-xs">
          {error}
        </p>
      )}
    </div>
  );
}

function handleExtensionReenabled(id: BuiltinExtensionId) {
  const { nextOverrides, unassignedActions } =
    reconcileReenabledExtensionShortcuts(
      useSettingsStore.getState().keyboardShortcutOverrides,
      id,
      (action) =>
        !action.extensionId || isExtensionGloballyEnabled(action.extensionId),
    );
  if (!unassignedActions.length) return;
  useSettingsStore.setState({ keyboardShortcutOverrides: nextOverrides });
  broadcastSettingsChanged();
  for (const action of unassignedActions) {
    toast.info(
      `${action.label} was unassigned because its shortcut is already in use.`,
    );
  }
}

export function SettingsWindow() {
  useAppZoomShortcuts();
  useCustomExtensionSync();
  const extensions = useCustomExtensionsStore((s) => s.extensions);
  const customLoaded = useCustomExtensionsStore((s) => s.loaded);
  const zoteroLoaded = useZoteroStore((s) => s.status !== null || !!s.error);
  const enabledExtensions = useEnabledExtensions();
  const activeCustom = extensions.filter(isActiveExtension);
  const groups = sectionGroups([
    ...BUILTIN_EXTENSIONS.filter((e) => enabledExtensions[e.id]).map(
      ({ id, name, icon }) => ({ id, label: name, icon }),
    ),
    ...activeCustom.map(({ id, manifest }) => ({
      id: customExtensionSectionId(id),
      label: manifest.name,
      icon: resolveExtensionIcon(manifest.icon),
    })),
  ]);
  const extensionSearchEntries = useExtensionSearchEntries(enabledExtensions);
  const activeShortcuts = useMemo(
    () =>
      KEYBOARD_SHORTCUT_ACTIONS.filter(
        (action) =>
          !action.extensionId || enabledExtensions[action.extensionId],
      ),
    [enabledExtensions],
  );
  useEffect(() => {
    void ensureAllExtensionStatusesLoaded();
    const onFocus = () => void ensureAllExtensionStatusesLoaded(true);
    window.addEventListener("focus", onFocus);
    const stop = listen(
      "zotero:config-changed",
      () => void useZoteroStore.getState().refreshStatus(),
    );
    return () => {
      window.removeEventListener("focus", onFocus);
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  const [activeSection, setActiveSection] = useState<SettingsSection>(() => {
    const section = new URLSearchParams(window.location.search).get("section");
    return section === "agent" ||
      section === "rendering" ||
      section === "keyboard" ||
      section === "storage" ||
      section === "about"
      ? section
      : isExtensionSettingsSection(section)
        ? section
        : "appearance";
  });
  const [pendingStorageProject, setPendingStorageProject] = useState(() =>
    new URLSearchParams(window.location.search).get("project"),
  );
  const activeExtension = getBuiltinExtensionBySettingsSection(activeSection);
  const customId = parseCustomExtensionSectionId(activeSection);
  const custom = activeCustom.find((e) => e.id === customId);
  const disabledId =
    customId && customLoaded && !custom
      ? customId
      : activeExtension &&
          (activeExtension.id !== "zotero" || zoteroLoaded) &&
          !enabledExtensions[activeExtension.id]
        ? activeExtension.id
        : null;
  useEffect(() => {
    if (!disabledId) return;
    setSearchQuery("");
    setActiveSection(EXTENSIONS_MANAGE_SECTION_ID);
    if (contentScrollRef.current) contentScrollRef.current.scrollTop = 0;
    setPendingScrollRowId(`manage-ext-${disabledId}`);
  }, [disabledId]);
  const unskipUpdateVersion = useSettingsStore((s) => s.unskipUpdateVersion);
  const autoDownloadUpdates = useSettingsStore((s) => s.autoDownloadUpdates);
  const {
    status: updateStatus,
    version: updateVersion,
    checking: checkingUpdate,
    checkForUpdate,
    skipUpdate,
    openRelease,
  } = useUpdater();
  const [agentProvider, setAgentProvider] = useState<DefaultAgent>(() => {
    const provider = new URLSearchParams(window.location.search).get(
      "provider",
    );
    return provider === "claude" ||
      provider === "codex" ||
      provider === "pi" ||
      provider === "antigravity"
      ? provider
      : useSettingsStore.getState().defaultAgent;
  });
  const selectAgentProvider = (provider: DefaultAgent) => {
    setAgentProvider(provider);
  };
  useEffect(() => {
    const storageProject = listen<string>(
      "settings-storage-project",
      ({ payload }) => {
        setPendingStorageProject(payload);
        setActiveSection("storage");
        setSearchQuery("");
        setPendingScrollRowId(null);
      },
    );
    const unlisten = listen<string>("settings-navigate", ({ payload }) => {
      const section =
        payload === "storage" ||
        payload === "about" ||
        payload === "keyboard" ||
        payload === "rendering"
          ? payload
          : isExtensionSettingsSection(payload)
            ? payload
            : null;
      if (section) {
        setActiveSection(section);
        setSearchQuery("");
        setPendingScrollRowId(null);
      }
      if (
        payload === "agent" ||
        payload === "claude" ||
        payload === "codex" ||
        payload === "pi" ||
        payload === "antigravity"
      ) {
        if (payload !== "agent") setAgentProvider(payload);
        setActiveSection("agent");
        setSearchQuery("");
        setPendingScrollRowId("agent-provider-tabs");
      }
    });
    if (new URLSearchParams(window.location.search).get("section") === "agent")
      setPendingScrollRowId("agent-provider-tabs");
    return () => {
      void storageProject.then((stop) => stop());
      void unlisten.then((stop) => stop());
    };
  }, []);
  const [version, setVersion] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const { theme, setTheme } = useAppTheme();
  const modeThemes = useSettingsStore((s) => s.modeThemes);
  const defaultAutoCompile = useSettingsStore((s) => s.defaultAutoCompile);
  const setDefaultAutoCompile = useSettingsStore(
    (s) => s.setDefaultAutoCompile,
  );
  const compilerBackend = useSettingsStore((s) => s.compilerBackend);
  const setCompilerBackend = useSettingsStore((s) => s.setCompilerBackend);
  const compilerEngine = useSettingsStore((s) => s.compilerEngine);
  const setCompilerEngine = useSettingsStore((s) => s.setCompilerEngine);
  const enabledProviders = useSettingsStore((s) => s.enabledProviders);
  const hasEnabledAgent = PROVIDER_ORDER.some(
    (provider) => enabledProviders[provider],
  );
  const defaultAgent = useSettingsStore((s) => s.defaultAgent);
  const defaultClaudeModel = useSettingsStore((s) => s.defaultClaudeModel);
  const setDefaultClaudeModel = useSettingsStore(
    (s) => s.setDefaultClaudeModel,
  );
  const defaultClaudeEffortLevel = useSettingsStore(
    (s) => s.defaultClaudeEffortLevel,
  );
  const setDefaultClaudeEffortLevel = useSettingsStore(
    (s) => s.setDefaultClaudeEffortLevel,
  );
  const defaultCodexModel = useSettingsStore((s) => s.defaultCodexModel);
  const setDefaultCodexModel = useSettingsStore((s) => s.setDefaultCodexModel);
  const defaultCodexReasoningEffort = useSettingsStore(
    (s) => s.defaultCodexReasoningEffort,
  );
  const setDefaultCodexReasoningEffort = useSettingsStore(
    (s) => s.setDefaultCodexReasoningEffort,
  );
  const pi = usePiSetupStore();
  const antigravity = useAntigravitySetupStore();
  const antigravityModel = useSettingsStore((s) => s.antigravityModel);
  const agy = useMemo(
    () =>
      antigravityDropdowns(antigravityModel, antigravity.models, (value) =>
        useSettingsStore.setState({ antigravityModel: value }),
      ),
    [antigravityModel, antigravity.models],
  );
  const antigravityEnabled = useSettingsStore(
    (s) => s.enabledProviders.antigravity,
  );
  const checkAntigravity = antigravity.checkStatus;
  useEffect(() => {
    void checkAntigravity();
  }, [checkAntigravity, antigravityEnabled]);
  const piPathSettings = usePiPathSettings();
  const piBinaryPath = useSettingsStore((s) => s.piBinaryPath);
  const piConfigDirectory = useSettingsStore((s) => s.piConfigDirectory);
  const piBinaryPaths = useSettingsStore((s) => s.piBinaryPaths);
  const piConfigDirectories = useSettingsStore((s) => s.piConfigDirectories);

  const defaultPiModel = useSettingsStore((s) => s.defaultPiModel);
  const setDefaultPiModel = useSettingsStore((s) => s.setDefaultPiModel);
  const defaultPiReasoningEffort = useSettingsStore(
    (s) => s.defaultPiReasoningEffort,
  );
  const setDefaultPiReasoningEffort = useSettingsStore(
    (s) => s.setDefaultPiReasoningEffort,
  );
  const piModelOptions = useMemo(
    () =>
      pi.models.map((model) => ({
        value: piModelValue(model),
        label: piModelLabel(piModelValue(model), pi.models),
      })),
    [pi.models],
  );
  const piModelInfo = findPiModel(pi.models, defaultPiModel);
  const piEffortOptions = piModelInfo?.reasoning
    ? piModelThinkingLevels(piModelInfo)
    : [];
  const piEffort = resolvePiThinkingLevel(
    piModelInfo,
    defaultPiReasoningEffort,
  );
  useEffect(() => {
    if (piEffort !== undefined && piEffort !== defaultPiReasoningEffort) {
      setDefaultPiReasoningEffort(piEffort);
    }
  }, [piEffort, defaultPiReasoningEffort, setDefaultPiReasoningEffort]);
  const discoveredClaudeModels = useClaudeModels();
  const claudeModelsStatus = useClaudeSetupStore((s) => s.modelsStatus);
  const claudeModelsError = useClaudeSetupStore((s) => s.modelsError);
  const checkClaudeStatus = useClaudeSetupStore((s) => s.checkStatus);
  const refreshClaudeModels = useClaudeSetupStore((s) => s.refreshModels);
  const defaultClaudeModelInfo = findClaudeModel(
    discoveredClaudeModels,
    defaultClaudeModel,
  );
  const claudeModelOptions = useMemo(() => {
    const options = discoveredClaudeModels.map((model) => ({
      value:
        model === defaultClaudeModelInfo ? defaultClaudeModel : model.value,
      label: claudeModelLabel(model.value, discoveredClaudeModels),
    }));
    if (!options.some((option) => option.value === defaultClaudeModel)) {
      options.push({
        value: defaultClaudeModel,
        label: claudeModelLabel(defaultClaudeModel),
      });
    }
    return options;
  }, [discoveredClaudeModels, defaultClaudeModelInfo, defaultClaudeModel]);
  const claudeEffortOptions = useMemo(
    () =>
      claudeModelEfforts(defaultClaudeModelInfo).map((value) => ({
        value,
        label:
          value === "xhigh"
            ? "Extra High"
            : value[0].toUpperCase() + value.slice(1),
      })),
    [defaultClaudeModelInfo],
  );
  useEffect(() => {
    if (
      defaultClaudeModelInfo &&
      claudeEffortOptions.length &&
      !claudeEffortOptions.some(
        (option) => option.value === defaultClaudeEffortLevel,
      )
    ) {
      setDefaultClaudeEffortLevel(
        claudeEffortOptions.find((option) => option.value === "medium")
          ?.value ?? claudeEffortOptions[0].value,
      );
    }
  }, [
    defaultClaudeModelInfo,
    claudeEffortOptions,
    defaultClaudeEffortLevel,
    setDefaultClaudeEffortLevel,
  ]);
  const discoveredCodexModels = useCodexModels();
  const checkCodexStatus = useCodexSetupStore((s) => s.checkStatus);
  const codexModelOptions = useMemo(() => {
    if (discoveredCodexModels.length === 0) {
      return FALLBACK_CODEX_MODEL_OPTIONS;
    }
    const options = discoveredCodexModels.map((model) => ({
      value: model.model,
      label: model.display_name || formatCodexModelName(model.model),
    }));
    return options;
  }, [discoveredCodexModels]);
  const defaultCodexModelInfo = discoveredCodexModels.find(
    (model) => model.model === defaultCodexModel,
  );
  useEffect(() => {
    const efforts = defaultCodexModelInfo?.supported_reasoning_efforts;
    if (
      efforts?.length &&
      !efforts.some((effort) => effort.value === defaultCodexReasoningEffort)
    ) {
      setDefaultCodexReasoningEffort(
        defaultCodexModelInfo?.default_reasoning_effort || efforts[0].value,
      );
    }
  }, [
    defaultCodexModelInfo,
    defaultCodexReasoningEffort,
    setDefaultCodexReasoningEffort,
  ]);
  const codexReasoningOptions = useMemo(() => {
    const efforts = defaultCodexModelInfo?.supported_reasoning_efforts;
    if (!efforts?.length) return FALLBACK_CODEX_REASONING_OPTIONS;
    const options = efforts.map((effort) => ({
      value: effort.value,
      label: codexEffortLabel(effort.value),
    }));
    if (
      !options.some((option) => option.value === defaultCodexReasoningEffort)
    ) {
      options.push({
        value: defaultCodexReasoningEffort,
        label: codexEffortLabel(defaultCodexReasoningEffort),
      });
    }
    return options;
  }, [defaultCodexModelInfo, defaultCodexReasoningEffort]);
  const defaultAgentExecutionMode = useSettingsStore(
    (s) => s.defaultAgentExecutionMode,
  );
  const setDefaultAgentExecutionMode = useSettingsStore(
    (s) => s.setDefaultAgentExecutionMode,
  );
  // What the app itself tells every chat, read-only. Loaded only when shown.
  const [appInstructionsOpen, setAppInstructionsOpen] = useState(false);
  const [appInstructionsRole, setAppInstructionsRole] =
    useState<ProjectRole>("author");
  const reviewerInstructions = appInstructionsRole === "reviewer";
  const globalAgentPrompt = useSettingsStore((s) =>
    reviewerInstructions ? s.reviewerAgentPrompt : s.globalAgentPrompt,
  );
  const setGlobalAgentPrompt = useSettingsStore((s) =>
    reviewerInstructions ? s.setReviewerAgentPrompt : s.setGlobalAgentPrompt,
  );
  const [globalPromptDrafts, setGlobalPromptDrafts] = useState<
    Record<ProjectRole, string | null>
  >({ author: null, reviewer: null });
  const globalPromptDraft = globalPromptDrafts[appInstructionsRole];
  const setGlobalPromptDraft = (draft: string | null) =>
    setGlobalPromptDrafts((drafts) => ({
      ...drafts,
      [appInstructionsRole]: draft,
    }));
  const globalPromptInput = useRef<HTMLTextAreaElement>(null);
  const [appInstructions, setAppInstructions] = useState<{
    provider: DefaultAgent;
    role: ProjectRole;
    text: string;
  } | null>(null);
  useEffect(() => {
    if (!appInstructionsOpen || !hasEnabledAgent) return;
    let current = true;
    const role = appInstructionsRole;
    invoke<string>("agent_app_instructions", { provider: agentProvider, role })
      .catch(() => "The app instructions could not be loaded.")
      .then((text) => {
        if (current)
          setAppInstructions({ provider: agentProvider, role, text });
      });
    return () => {
      current = false;
    };
  }, [
    appInstructionsOpen,
    hasEnabledAgent,
    agentProvider,
    appInstructionsRole,
  ]);
  const editorColorScheme = useSettingsStore((s) => s.editorColorScheme);
  const setEditorColorScheme = useSettingsStore((s) => s.setEditorColorScheme);
  const editorFontSize = useSettingsStore((s) => s.editorFontSize);
  const showEditorMinimap = useSettingsStore((s) => s.showEditorMinimap);
  const setShowEditorMinimap = useSettingsStore((s) => s.setShowEditorMinimap);
  const setEditorFontSize = useSettingsStore((s) => s.setEditorFontSize);
  const markdownLoadTyporaThemes = useSettingsStore(
    (s) => s.markdownLoadTyporaThemes,
  );
  const defaultMarkdownMathEngine = useSettingsStore(
    (s) => s.defaultMarkdownMathEngine,
  );
  const setDefaultMarkdownMathEngine = useSettingsStore(
    (s) => s.setDefaultMarkdownMathEngine,
  );
  const setMarkdownLoadTyporaThemes = useSettingsStore(
    (s) => s.setMarkdownLoadTyporaThemes,
  );
  const markdownThemeDirectory = useSettingsStore(
    (s) => s.markdownThemeDirectory,
  );
  const setMarkdownThemeDirectory = useSettingsStore(
    (s) => s.setMarkdownThemeDirectory,
  );
  const markdownSeparateLightDarkThemes = useSettingsStore(
    (s) => s.markdownSeparateLightDarkThemes,
  );
  const setMarkdownSeparateLightDarkThemes = useSettingsStore(
    (s) => s.setMarkdownSeparateLightDarkThemes,
  );
  const markdownPreviewTheme = useSettingsStore((s) => s.markdownPreviewTheme);
  const setMarkdownPreviewTheme = useSettingsStore(
    (s) => s.setMarkdownPreviewTheme,
  );
  const markdownPreviewLightTheme = useSettingsStore(
    (s) => s.markdownPreviewLightTheme,
  );
  const setMarkdownPreviewLightTheme = useSettingsStore(
    (s) => s.setMarkdownPreviewLightTheme,
  );
  const markdownPreviewDarkTheme = useSettingsStore(
    (s) => s.markdownPreviewDarkTheme,
  );
  const setMarkdownPreviewDarkTheme = useSettingsStore(
    (s) => s.setMarkdownPreviewDarkTheme,
  );
  const showTooltips = useSettingsStore((s) => s.showTooltips);
  const tooltipHoverDelay = useSettingsStore((s) => s.tooltipHoverDelay);
  const setShowTooltips = useSettingsStore((s) => s.setShowTooltips);
  const setTooltipHoverDelay = useSettingsStore((s) => s.setTooltipHoverDelay);
  const solarModeLevel = useSettingsStore((s) => s.solarModeLevel);
  const setSolarModeLevel = useSettingsStore((s) => s.setSolarModeLevel);
  const catDisplayMode = useSettingsStore((s) => s.catDisplayMode);
  const setCatDisplayMode = useSettingsStore((s) => s.setCatDisplayMode);
  const catStaticDisplay = useSettingsStore((s) => s.catStaticDisplay);
  const setCatStaticDisplay = useSettingsStore((s) => s.setCatStaticDisplay);
  const catCustomText = useSettingsStore((s) => s.catCustomText);
  const setCatCustomText = useSettingsStore((s) => s.setCatCustomText);
  const catSelectedCcfddlDeadline = useSettingsStore(
    (s) => s.catSelectedCcfddlDeadline,
  );
  const catDisplayTimezone = useSettingsStore((s) => s.catDisplayTimezone);
  const setCatDisplayTimezone = useSettingsStore(
    (s) => s.setCatDisplayTimezone,
  );
  const catCountdownPrecision = useSettingsStore(
    (s) => s.catCountdownPrecision,
  );
  const setCatCountdownPrecision = useSettingsStore(
    (s) => s.setCatCountdownPrecision,
  );
  const keyboardShortcutOverrides = useSettingsStore(
    (s) => s.keyboardShortcutOverrides,
  );
  const setKeyboardShortcut = useSettingsStore((s) => s.setKeyboardShortcut);
  const resetKeyboardShortcut = useSettingsStore(
    (s) => s.resetKeyboardShortcut,
  );
  const [recordingShortcut, setRecordingShortcut] =
    useState<KeyboardShortcutActionId | null>(null);
  const [shortcutError, setShortcutError] = useState<{
    actionId: KeyboardShortcutActionId;
    message: string;
  } | null>(null);
  const [pendingScrollRowId, setPendingScrollRowId] = useState<string | null>(
    null,
  );
  const [installedMarkdownThemes, setInstalledMarkdownThemes] = useState<
    InstalledMarkdownTheme[]
  >([]);
  const [resolvedMarkdownThemeDirectory, setResolvedMarkdownThemeDirectory] =
    useState<string | null>(null);
  const [markdownThemeDirectoryDraft, setMarkdownThemeDirectoryDraft] =
    useState("");
  const [markdownThemeFolderStatus, setMarkdownThemeFolderStatus] = useState<
    "loading" | "ready" | "not-found" | "error"
  >("loading");
  const markdownThemeDirectoryInputRef = useRef<HTMLInputElement>(null);
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const normalizedSearchQuery = searchQuery.trim().toLowerCase();
  useEffect(() => {
    void Promise.allSettled([
      usePiSetupStore.getState().checkStatus(),
      checkCodexStatus(),
      checkClaudeStatus(),
    ]).then(() => useCliUpdatesStore.getState().checkUpdates({ force: false }));
  }, [checkCodexStatus, checkClaudeStatus]);

  const claudeStatus = useClaudeSetupStore((s) => s.status);
  const claudeVersion = useClaudeSetupStore((s) => s.version);
  const codexStatus = useCodexSetupStore((s) => s.status);
  const codexVersion = useCodexSetupStore((s) => s.version);
  const cli = agentProvider === "antigravity" ? null : agentProvider;
  const setup =
    cli &&
    {
      claude: {
        status: claudeStatus,
        version: claudeVersion,
        checkStatus: checkClaudeStatus,
      },
      codex: {
        status: codexStatus,
        version: codexVersion,
        checkStatus: checkCodexStatus,
      },
      pi,
    }[cli];
  const update = useAvailableCliUpdate(agentProvider);
  const [checkingCli, setCheckingCli] = useState<CliProvider | null>(null);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  useEffect(() => {
    if (!copiedCommand) return;
    const timer = window.setTimeout(() => setCopiedCommand(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedCommand]);
  const copyCommand = async () => {
    if (update && (await copyUpdateCommand(update.updateCommand)))
      setCopiedCommand(update.updateCommand);
  };
  const checkCli = async () => {
    if (!setup || !cli) return;
    setCheckingCli(cli);
    try {
      await setup.checkStatus();
      await useCliUpdatesStore.getState().checkUpdates({ force: true });
    } finally {
      setCheckingCli(null);
    }
  };
  const verifying = setup?.status === "checking";
  const cliBusy = verifying || checkingCli === cli;
  const cliRow = cli &&
    setup &&
    (cli === "pi" || setup.status === "ready" || checkingCli === cli) && (
      <>
        <SettingsRow title={cli === "pi" ? "Verification" : "CLI"}>
          <span
            role="status"
            aria-label={
              cli === "pi" ? "Pi verification" : `${HARNESSES[cli].label} CLI`
            }
          >
            <SettingsStatus
              tone={
                verifying
                  ? "busy"
                  : setup.status !== "ready"
                    ? "muted"
                    : update
                      ? "warning"
                      : "good"
              }
            >
              {verifying
                ? "Verifying…"
                : setup.status !== "ready"
                  ? "Not verified"
                  : update
                    ? `${cliVersion(setup.version)} → ${cliVersion(update.latestVersion)}`
                    : cli === "pi" && setup.version
                      ? `Verified · ${cliVersion(setup.version)}`
                      : cliVersion(setup.version) || "Ready"}
            </SettingsStatus>
          </span>
          {update && (
            <Hint content={update.updateCommand}>
              <SettingsAction
                disabled={update.updating || cliBusy}
                onClick={() =>
                  update.canUpdateInApp
                    ? void useCliUpdatesStore.getState().updateProvider(cli)
                    : void copyCommand()
                }
              >
                {update.updating ? (
                  <>
                    <LoaderCircleIcon className="size-3 animate-spin" />
                    Updating…
                  </>
                ) : update.canUpdateInApp ? (
                  "Update"
                ) : copiedCommand === update.updateCommand ? (
                  "Copied"
                ) : (
                  "Copy command"
                )}
              </SettingsAction>
            </Hint>
          )}
          <SettingsIconAction
            aria-label={
              cli === "pi" ? "Refresh Pi verification" : "Check for updates"
            }
            title="Check for updates"
            disabled={
              cliBusy ||
              update?.updating ||
              (cli === "pi" &&
                (pi.modelsStatus === "loading" ||
                  piBinaryPaths?.length === 0 ||
                  piConfigDirectories?.length === 0))
            }
            onClick={() => void checkCli()}
          >
            <RefreshCwIcon
              className={cn("size-3", cliBusy && "animate-spin")}
            />
          </SettingsIconAction>
        </SettingsRow>
        {update?.updateError && (
          <SettingsNotice
            tone="error"
            action={
              <SettingsUtility onClick={copyCommand}>
                {copiedCommand === update.updateCommand
                  ? "Copied"
                  : "Copy command"}
              </SettingsUtility>
            }
          >
            <span className="wrap-anywhere" role="alert">
              {update.updateError}
            </span>
          </SettingsNotice>
        )}
      </>
    );

  useEffect(() => {
    let cancelled = false;
    setInstalledMarkdownThemes([]);
    setResolvedMarkdownThemeDirectory(null);
    if (!markdownLoadTyporaThemes) {
      setMarkdownThemeFolderStatus("not-found");
      return;
    }
    setMarkdownThemeFolderStatus("loading");
    resolveMarkdownThemeDirectory(markdownThemeDirectory)
      .then(async (directory) => {
        if (cancelled) return;
        if (!directory) {
          setMarkdownThemeFolderStatus("not-found");
          return;
        }
        setResolvedMarkdownThemeDirectory(directory);
        const themes = await listMarkdownThemes(directory);
        if (cancelled) return;
        setInstalledMarkdownThemes(themes);
        setMarkdownThemeFolderStatus("ready");
      })
      .catch(() => {
        if (cancelled) return;
        setInstalledMarkdownThemes([]);
        setMarkdownThemeFolderStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [markdownLoadTyporaThemes, markdownThemeDirectory]);

  useEffect(() => {
    if (document.activeElement === markdownThemeDirectoryInputRef.current) {
      return;
    }
    setMarkdownThemeDirectoryDraft(
      markdownThemeDirectory ?? resolvedMarkdownThemeDirectory ?? "",
    );
  }, [markdownThemeDirectory, resolvedMarkdownThemeDirectory]);

  useEffect(() => {
    if (
      discoveredClaudeModels.length > 0 &&
      !findClaudeModel(discoveredClaudeModels, defaultClaudeModel)
    ) {
      setDefaultClaudeModel(
        discoveredClaudeModels.find((model) => model.value === "default")
          ?.value ?? discoveredClaudeModels[0].value,
      );
    }
  }, [defaultClaudeModel, discoveredClaudeModels, setDefaultClaudeModel]);

  useEffect(() => {
    if (
      discoveredCodexModels.length > 0 &&
      !discoveredCodexModels.some((model) => model.model === defaultCodexModel)
    ) {
      setDefaultCodexModel(
        discoveredCodexModels.find((model) => model.is_default)?.model ??
          discoveredCodexModels[0].model,
      );
    }
  }, [defaultCodexModel, discoveredCodexModels, setDefaultCodexModel]);

  useEffect(() => {
    if (
      defaultCodexModelInfo &&
      !defaultCodexModelInfo.supported_reasoning_efforts.some(
        (effort) => effort.value === defaultCodexReasoningEffort,
      )
    ) {
      setDefaultCodexReasoningEffort(
        defaultCodexModelInfo.default_reasoning_effort,
      );
    }
  }, [
    defaultCodexModelInfo,
    defaultCodexReasoningEffort,
    setDefaultCodexReasoningEffort,
  ]);
  const resolvedTheme: ThemeOption =
    theme === "light" || theme === "dark" ? theme : "system";
  const effectiveMarkdownPreviewTheme =
    markdownLoadTyporaThemes || isBuiltInMarkdownTheme(markdownPreviewTheme)
      ? markdownPreviewTheme
      : GITHUB_LIGHT_MARKDOWN_THEME_ID;
  const effectiveMarkdownPreviewLightTheme =
    markdownLoadTyporaThemes ||
    isBuiltInMarkdownTheme(markdownPreviewLightTheme)
      ? markdownPreviewLightTheme
      : GITHUB_LIGHT_MARKDOWN_THEME_ID;
  const effectiveMarkdownPreviewDarkTheme =
    markdownLoadTyporaThemes || isBuiltInMarkdownTheme(markdownPreviewDarkTheme)
      ? markdownPreviewDarkTheme
      : GITHUB_DARK_MARKDOWN_THEME_ID;
  const markdownThemeOptions = useMemo(() => {
    const options: Array<{
      value: string;
      label: string;
    }> = [
      ...BUILT_IN_MARKDOWN_THEME_OPTIONS,
      ...installedMarkdownThemes.map((theme) => ({
        value: theme.path,
        label: theme.label,
      })),
    ];
    const configuredThemes = markdownLoadTyporaThemes
      ? [
          markdownPreviewTheme,
          markdownPreviewLightTheme,
          markdownPreviewDarkTheme,
        ]
      : [];
    for (const configuredTheme of configuredThemes) {
      if (
        isBuiltInMarkdownTheme(configuredTheme) ||
        options.some((option) => option.value === configuredTheme)
      ) {
        continue;
      }
      options.push({
        value: configuredTheme,
        label: `${markdownThemeLabel(markdownThemeFileName(configuredTheme))} (unavailable)`,
      });
    }
    return options;
  }, [
    installedMarkdownThemes,
    markdownLoadTyporaThemes,
    markdownPreviewDarkTheme,
    markdownPreviewLightTheme,
    markdownPreviewTheme,
  ]);
  const markdownThemeValueLabel = getOptionLabel(
    markdownThemeOptions,
    effectiveMarkdownPreviewTheme,
  );
  const markdownLightThemeValueLabel = getOptionLabel(
    markdownThemeOptions,
    effectiveMarkdownPreviewLightTheme,
  );
  const markdownDarkThemeValueLabel = getOptionLabel(
    markdownThemeOptions,
    effectiveMarkdownPreviewDarkTheme,
  );
  const catPreview =
    catDisplayMode === "ccfddl"
      ? resolveCcfddlCatLabel({
          mode: "ccfddl",
          selectedEntry: catSelectedCcfddlDeadline,
          countdownPrecision: catCountdownPrecision,
        }).replace("\n", " · ")
      : resolveStaticCatText(catStaticDisplay, catCustomText);
  const searchableSettings = useMemo(() => {
    const conferenceValue = catSelectedCcfddlDeadline
      ? `${catSelectedCcfddlDeadline.displayTitle} · ${catSelectedCcfddlDeadline.deadline} ${catSelectedCcfddlDeadline.sourceTimezone}`
      : undefined;
    const settings: SearchableSetting[] = [
      {
        id: "appearance-theme",
        section: "appearance",
        label: "Appearance",
        valueLabel: getOptionLabel(THEME_OPTIONS, resolvedTheme),
        searchText: [
          "Appearance",
          "Light Dark System",
          getOptionLabel(THEME_OPTIONS, resolvedTheme),
          ...getOptionSearchText(THEME_OPTIONS),
        ],
        searchOptions: getSearchOptions(THEME_OPTIONS),
      },
      {
        id: "appearance-app-zoom",
        section: "appearance",
        label: "App zoom",
        searchText: ["App zoom", "Scale interface size zoom in out reset"],
      },
      {
        id: "appearance-show-tooltips",
        section: "appearance",
        label: "Show tooltips",
        searchText: ["Show tooltips", "Hints hover help visibility"],
      },
      {
        id: "appearance-tooltip-delay",
        section: "appearance",
        label: "Hover delay",
        searchText: ["Tooltip hover delay", "400 ms immediate"],
      },
      ...WORKSPACE_MODES.map(({ id, label }) => ({
        id: `appearance-mode-theme-${id}`,
        section: "appearance" as const,
        label: `${label} theme`,
        valueLabel: getOptionLabel(UI_THEME_OPTIONS, modeThemes[id]),
        searchText: [
          `${label} theme`,
          "Workspace themes style",
          ...getOptionSearchText(UI_THEME_OPTIONS),
        ],
        searchOptions: getSearchOptions(UI_THEME_OPTIONS),
      })),
      {
        id: "appearance-solarize",
        section: "appearance",
        label: "Solarize",
        valueLabel: SOLAR_MODE_LABELS[solarModeLevel],
        searchText: [
          "Solarize",
          SOLAR_MODE_LABELS[solarModeLevel],
          ...getOptionSearchText(SOLAR_MODE_OPTIONS),
        ],
        searchOptions: getSearchOptions(SOLAR_MODE_OPTIONS),
      },
      {
        id: "appearance-editor-color-scheme",
        section: "appearance",
        label: "Editor color scheme",
        valueLabel: getOptionLabel(
          EDITOR_COLOR_SCHEME_OPTIONS,
          editorColorScheme,
        ),
        searchText: [
          "Editor color scheme",
          getOptionLabel(EDITOR_COLOR_SCHEME_OPTIONS, editorColorScheme),
          ...getOptionSearchText(EDITOR_COLOR_SCHEME_OPTIONS),
        ],
        searchOptions: getSearchOptions(EDITOR_COLOR_SCHEME_OPTIONS),
      },
      {
        id: "appearance-editor-minimap",
        section: "appearance",
        label: "Show minimap",
        valueLabel: showEditorMinimap ? "On" : "Off",
        searchText: [
          "Show minimap",
          "Editor navigation scrollbar",
          showEditorMinimap ? "On" : "Off",
        ],
      },
      {
        id: "appearance-editor-font-size",
        section: "appearance",
        label: "Editor font size",
        valueLabel: `${editorFontSize}px`,
        searchText: [
          "Editor font size",
          `${editorFontSize}px`,
          ...getOptionSearchText(EDITOR_FONT_SIZE_OPTIONS),
        ],
        searchOptions: getSearchOptions(EDITOR_FONT_SIZE_OPTIONS),
      },
      {
        id: "rendering-markdown-math-engine",
        section: "rendering",
        label: "Default math engine",
        valueLabel: getOptionLabel(
          MARKDOWN_MATH_ENGINE_OPTIONS,
          defaultMarkdownMathEngine,
        ),
        searchText: [
          "Markdown LaTeX default math engine",
          ...getOptionSearchText(MARKDOWN_MATH_ENGINE_OPTIONS),
        ],
        searchOptions: getSearchOptions(MARKDOWN_MATH_ENGINE_OPTIONS),
      },
      {
        id: "rendering-markdown-load-typora-themes",
        section: "rendering",
        label: "Load Typora themes",
        valueLabel: markdownLoadTyporaThemes ? "On" : "Off",
        searchText: [
          "Load Typora Themes",
          "Markdown Preview CSS Themes",
          markdownLoadTyporaThemes ? "On" : "Off",
        ],
      },
      ...(markdownLoadTyporaThemes
        ? [
            {
              id: "rendering-markdown-theme-folder",
              section: "rendering" as const,
              label: "Typora Theme Folder",
              valueLabel: resolvedMarkdownThemeDirectory ?? undefined,
              searchText: [
                "Typora Theme Folder",
                "Markdown Preview CSS Themes",
                markdownThemeDirectory ? "Custom folder" : "Default folder",
                resolvedMarkdownThemeDirectory ?? "",
              ],
            },
          ]
        : []),
      {
        id: "rendering-markdown-separate-themes",
        section: "rendering",
        label: "Separate Light and Dark Themes",
        valueLabel: markdownSeparateLightDarkThemes ? "On" : "Off",
        searchText: [
          "Separate Light and Dark Themes",
          "Markdown Preview Theme Mode",
          markdownSeparateLightDarkThemes ? "On" : "Off",
        ],
      },
      ...(markdownSeparateLightDarkThemes
        ? [
            {
              id: "rendering-markdown-light-theme",
              section: "rendering" as const,
              label: "Light Markdown Theme",
              valueLabel: markdownLightThemeValueLabel,
              searchText: [
                "Light Markdown Theme",
                "Markdown Preview Theme",
                "Typora CSS",
                markdownLightThemeValueLabel,
                ...getOptionSearchText(markdownThemeOptions),
              ],
              searchOptions: getSearchOptions(markdownThemeOptions),
            },
            {
              id: "rendering-markdown-dark-theme",
              section: "rendering" as const,
              label: "Dark Markdown Theme",
              valueLabel: markdownDarkThemeValueLabel,
              searchText: [
                "Dark Markdown Theme",
                "Markdown Preview Theme",
                "Typora CSS",
                markdownDarkThemeValueLabel,
                ...getOptionSearchText(markdownThemeOptions),
              ],
              searchOptions: getSearchOptions(markdownThemeOptions),
            },
          ]
        : [
            {
              id: "rendering-markdown-theme",
              section: "rendering" as const,
              label: "Markdown Theme",
              valueLabel: markdownThemeValueLabel,
              searchText: [
                "Markdown Theme",
                "Markdown Preview Theme",
                "Typora CSS",
                markdownThemeValueLabel,
                ...getOptionSearchText(markdownThemeOptions),
              ],
              searchOptions: getSearchOptions(markdownThemeOptions),
            },
          ]),
      {
        id: "cat-display",
        section: "cat",
        label: "Display",
        valueLabel: getOptionLabel(CAT_MODE_OPTIONS, catDisplayMode),
        searchText: [
          "Display",
          "Cat Display",
          getOptionLabel(CAT_MODE_OPTIONS, catDisplayMode),
          ...getOptionSearchText(CAT_MODE_OPTIONS),
        ],
        searchOptions: getSearchOptions(CAT_MODE_OPTIONS),
      },
      {
        id: "cat-preview",
        section: "cat",
        label: "Preview",
        valueLabel: catPreview,
        searchText: ["Preview", catPreview],
      },
      {
        id: "agent-default-agent",
        section: "agent",
        label: "Default Agent",
        valueLabel: getOptionLabel(AGENT_OPTIONS, defaultAgent),
        searchText: [
          "Default Agent",
          getOptionLabel(AGENT_OPTIONS, defaultAgent),
          ...getOptionSearchText(AGENT_OPTIONS),
        ],
        searchOptions: getSearchOptions(AGENT_OPTIONS),
      },
      {
        id: "agent-custom-models",
        section: "agent",
        label: "Legacy models",
        searchText: [
          "legacy models",
          "custom models",
          "add model",
          "model ID",
          "Claude",
          "Codex",
        ],
      },
      {
        id: "agent-claude-model",
        section: "agent",
        label: "Claude Model",
        valueLabel: getOptionLabel(claudeModelOptions, defaultClaudeModel),
        searchText: [
          "Claude Model",
          getOptionLabel(claudeModelOptions, defaultClaudeModel),
          ...getOptionSearchText(claudeModelOptions),
        ],
        searchOptions: getSearchOptions(claudeModelOptions),
      },
      {
        id: "agent-claude-effort",
        section: "agent",
        label: "Claude Effort",
        valueLabel: getOptionLabel(
          claudeEffortOptions,
          defaultClaudeEffortLevel,
        ),
        searchText: [
          "Claude Effort",
          getOptionLabel(claudeEffortOptions, defaultClaudeEffortLevel),
          ...getOptionSearchText(claudeEffortOptions),
        ],
        searchOptions: getSearchOptions(claudeEffortOptions),
      },
      {
        id: "agent-pi-executable",
        section: "agent",
        label: "Pi executable",
        valueLabel: piBinaryPath || "Select…",
        searchText: [
          "pi",
          "installation",
          "path",
          "executable",
          "binary",
          "browse",
        ],
      },
      {
        id: "agent-pi-config",
        section: "agent",
        label: "Pi config folder",
        valueLabel: piConfigDirectory || "Select…",
        searchText: ["pi", "config", "folder", "directory", "path", "browse"],
      },
      {
        id: "agent-pi-model",
        section: "agent",
        label: "Pi Model",
        valueLabel: piModelLabel(defaultPiModel, pi.models),
        searchText: [
          "pi",
          "model",
          "local",
          ...getOptionSearchText(piModelOptions),
        ],
        searchOptions: getSearchOptions(piModelOptions),
      },
      {
        id: "agent-codex-model",
        section: "agent",
        label: "Codex Model",
        valueLabel: getOptionLabel(codexModelOptions, defaultCodexModel),
        searchText: [
          "Codex Model",
          getOptionLabel(codexModelOptions, defaultCodexModel),
          ...getOptionSearchText(codexModelOptions),
        ],
        searchOptions: getSearchOptions(codexModelOptions),
      },
      {
        id: "agent-codex-reasoning",
        section: "agent",
        label: "Codex Reasoning",
        valueLabel: getOptionLabel(
          codexReasoningOptions,
          defaultCodexReasoningEffort,
        ),
        searchText: [
          "Codex Reasoning",
          getOptionLabel(codexReasoningOptions, defaultCodexReasoningEffort),
          ...getOptionSearchText(codexReasoningOptions),
        ],
        searchOptions: getSearchOptions(codexReasoningOptions),
      },
      {
        id: "agent-antigravity-model",
        section: "agent",
        scrollRowId: antigravityEnabled ? undefined : "agent-provider-tabs",
        label: "Antigravity Model",
        valueLabel:
          getOptionLabel(agy.model.options, agy.model.value) ||
          agy.model.placeholder,
        searchText: [
          "Antigravity Model",
          agy.model.placeholder,
          ...getOptionSearchText(agy.model.options),
        ],
        searchOptions: getSearchOptions(agy.model.options),
      },
      {
        id: "agent-antigravity-level",
        section: "agent",
        scrollRowId:
          antigravityEnabled && agy.effort ? undefined : "agent-provider-tabs",
        label: "Antigravity Thinking level",
        valueLabel: agy.effort
          ? getOptionLabel(agy.effort.options, agy.effort.value)
          : undefined,
        searchText: [
          "Antigravity Thinking level",
          "Antigravity effort",
          ...getOptionSearchText(agy.effort?.options ?? []),
        ],
        searchOptions: getSearchOptions(agy.effort?.options ?? []),
      },
      {
        id: "agent-default-mode",
        section: "agent",
        label: "Default",
        valueLabel: getOptionLabel(
          AGENT_MODE_OPTIONS,
          defaultAgentExecutionMode,
        ),
        searchText: [
          "Default",
          "Approval mode",
          getOptionLabel(AGENT_MODE_OPTIONS, defaultAgentExecutionMode),
          ...getOptionSearchText(AGENT_MODE_OPTIONS),
        ],
        searchOptions: getSearchOptions(AGENT_MODE_OPTIONS),
      },
      {
        id: "agent-app-instructions",
        section: "agent",
        label: "App instructions",
        valueLabel: "View",
        searchText: ["App instructions", "System Prompt", "Agent Prompt"],
      },
      {
        id: "agent-global-instructions",
        section: "agent",
        label: "Global instructions",
        valueLabel: globalAgentPrompt.trim() ? "Set" : "Empty",
        searchText: ["Global Instructions", "System Prompt", "Agent Prompt"],
      },
      {
        id: "agent-prompt-library",
        section: "agent",
        label: "Prompt Library",
        valueLabel: "Manage",
        searchText: [
          "Prompt Library",
          "Saved prompts",
          "Predefined prompts",
          "Proofread",
        ],
      },
      {
        id: "auto-compile",
        section: "rendering",
        label: "Auto compile",
        valueLabel: defaultAutoCompile ? "On" : "Off",
        searchText: [
          "Auto compile",
          "Automatic recompilation",
          "New projects",
          "Default",
        ],
      },
      {
        id: "compiler-backend",
        section: "rendering",
        label: "Backend",
        valueLabel: getOptionLabel(COMPILER_OPTIONS, compilerBackend),
        searchText: [
          "Backend",
          "Compiler Backend",
          getOptionLabel(COMPILER_OPTIONS, compilerBackend),
          ...getOptionSearchText(COMPILER_OPTIONS),
        ],
        searchOptions: getSearchOptions(COMPILER_OPTIONS),
      },
      {
        id: "compiler-engine",
        section: "rendering",
        label: "Engine",
        valueLabel: getOptionLabel(COMPILER_ENGINE_OPTIONS, compilerEngine),
        searchText: [
          "Engine",
          "LaTeX Engine",
          getOptionLabel(COMPILER_ENGINE_OPTIONS, compilerEngine),
          ...getOptionSearchText(COMPILER_ENGINE_OPTIONS),
        ],
        searchOptions: getSearchOptions(COMPILER_ENGINE_OPTIONS),
      },
      ...activeShortcuts.map((action) => {
        const binding = resolveKeyboardShortcut(
          keyboardShortcutOverrides,
          action.id,
        );
        const valueLabel = binding
          ? formatKeyboardShortcut(binding)
          : "Unassigned";
        return {
          id: `keyboard-${action.id}`,
          section: "keyboard" as const,
          label: action.label,
          valueLabel,
          searchText: [
            action.label,
            action.description,
            action.group,
            "Keyboard Hotkeys Shortcuts",
            valueLabel,
          ],
        };
      }),
      ...extensionSearchEntries,
      {
        id: "storage-projects",
        section: "storage",
        label: "Stored projects",
        searchText: [
          "Storage",
          "disk",
          "history",
          "cache",
          "project",
          "sessions",
          "cleanup",
          "space",
        ],
      },
      {
        id: "about-version",
        section: "about",
        label: "Version",
        valueLabel: version || "Unknown",
        searchText: ["Version", version || "Unknown"],
      },
      {
        id: "about-updates",
        section: "about",
        label: "Updates",
        searchText: [
          "Updates",
          "Check for updates",
          "Download",
          "GitHub",
          "Manual installation",
          "Install update",
          "Download updates automatically",
          "Restart to update",
          "Skip this version",
          "Undo skip",
        ],
      },
      {
        id: "about-update-channel",
        section: "about",
        label: "Update channel",
        valueLabel: "GitHub Releases",
        searchText: ["Update Channel", "GitHub Releases"],
      },
    ];

    if (catDisplayMode === "ccfddl") {
      settings.splice(
        5,
        0,
        {
          id: "cat-conference-deadline",
          section: "cat",
          label: "Conference Deadline",
          valueLabel: conferenceValue,
          searchText: [
            "Conference Deadline",
            catSelectedCcfddlDeadline?.displayTitle ?? "",
            catSelectedCcfddlDeadline?.deadline ?? "",
            catSelectedCcfddlDeadline?.sourceTimezone ?? "",
          ],
        },
        {
          id: "cat-time-zone",
          section: "cat",
          label: "Time Zone",
          valueLabel: getOptionLabel(CAT_TIMEZONE_OPTIONS, catDisplayTimezone),
          searchText: [
            "Time Zone",
            getOptionLabel(CAT_TIMEZONE_OPTIONS, catDisplayTimezone),
            ...getOptionSearchText(CAT_TIMEZONE_OPTIONS),
          ],
          searchOptions: getSearchOptions(CAT_TIMEZONE_OPTIONS),
        },
        {
          id: "cat-countdown",
          section: "cat",
          label: "Countdown",
          valueLabel: getOptionLabel(
            CAT_COUNTDOWN_OPTIONS,
            catCountdownPrecision,
          ),
          searchText: [
            "Countdown",
            getOptionLabel(CAT_COUNTDOWN_OPTIONS, catCountdownPrecision),
            ...getOptionSearchText(CAT_COUNTDOWN_OPTIONS),
          ],
          searchOptions: getSearchOptions(CAT_COUNTDOWN_OPTIONS),
        },
      );
    } else {
      settings.splice(5, 0, {
        id: "cat-static-text",
        section: "cat",
        label: "Static Text",
        valueLabel: getOptionLabel(CAT_STATIC_OPTIONS, catStaticDisplay),
        searchText: [
          "Static Text",
          getOptionLabel(CAT_STATIC_OPTIONS, catStaticDisplay),
          ...getOptionSearchText(CAT_STATIC_OPTIONS),
        ],
        searchOptions: getSearchOptions(CAT_STATIC_OPTIONS),
      });
      if (catStaticDisplay === "custom") {
        settings.splice(6, 0, {
          id: "cat-custom-text",
          section: "cat",
          label: "Custom text",
          valueLabel: catCustomText,
          searchText: ["Custom Text", catCustomText],
        });
      }
    }

    for (const setting of settings) {
      if (setting.section === "rendering") {
        setting.searchText.push("Documents", "Rendering");
      }
    }
    return settings;
  }, [
    agy,
    antigravityEnabled,
    catCountdownPrecision,
    catCustomText,
    catDisplayMode,
    catDisplayTimezone,
    catPreview,
    catSelectedCcfddlDeadline,
    catStaticDisplay,
    defaultAutoCompile,
    compilerBackend,
    compilerEngine,
    codexModelOptions,
    codexReasoningOptions,
    defaultPiModel,
    pi.models,
    piBinaryPath,
    piConfigDirectory,
    piModelOptions,
    claudeModelOptions,
    claudeEffortOptions,
    defaultAgent,
    defaultClaudeEffortLevel,
    defaultClaudeModel,
    defaultCodexModel,
    defaultCodexReasoningEffort,
    defaultAgentExecutionMode,
    globalAgentPrompt,
    keyboardShortcutOverrides,
    activeShortcuts,
    extensionSearchEntries,
    editorColorScheme,
    editorFontSize,
    showEditorMinimap,
    markdownDarkThemeValueLabel,
    markdownLightThemeValueLabel,
    markdownLoadTyporaThemes,
    defaultMarkdownMathEngine,
    markdownSeparateLightDarkThemes,
    markdownThemeDirectory,
    markdownThemeOptions,
    markdownThemeValueLabel,
    modeThemes,
    resolvedMarkdownThemeDirectory,
    resolvedTheme,
    solarModeLevel,
    version,
  ]);
  const searchMatchesBySection = useMemo(() => {
    if (!normalizedSearchQuery)
      return new Map<SettingsSection, SearchMatch[]>();

    const matchesBySection = new Map<SettingsSection, SearchMatch[]>();
    for (const setting of searchableSettings) {
      if (
        !setting.searchText.some((text) =>
          text.toLowerCase().includes(normalizedSearchQuery),
        )
      ) {
        continue;
      }
      const labelOrSelectedValueMatches =
        setting.label.toLowerCase().includes(normalizedSearchQuery) ||
        setting.valueLabel?.toLowerCase().includes(normalizedSearchQuery);
      const matchedOption = labelOrSelectedValueMatches
        ? undefined
        : setting.searchOptions?.find(
            (option) =>
              option.label !== setting.valueLabel &&
              (option.label.toLowerCase().includes(normalizedSearchQuery) ||
                option.value.toLowerCase().includes(normalizedSearchQuery)),
          );
      const sectionMatches = matchesBySection.get(setting.section) ?? [];
      sectionMatches.push({
        id: setting.id,
        scrollRowId: setting.scrollRowId,
        section: setting.section,
        label: setting.label,
        valueLabel: setting.valueLabel,
        matchedOptionLabel: matchedOption?.label,
      });
      matchesBySection.set(setting.section, sectionMatches);
    }

    return matchesBySection;
  }, [normalizedSearchQuery, searchableSettings]);

  useEffect(() => {
    resolveAppVersion().then(setVersion);
  }, []);

  useEffect(() => {
    setRecordingShortcut(null);
    setShortcutError(null);
  }, [activeSection]);

  useEffect(() => {
    if (!pendingScrollRowId) return;

    const frameId = requestAnimationFrame(() => {
      const row = contentScrollRef.current?.querySelector<HTMLElement>(
        `[data-settings-row-id="${pendingScrollRowId}"]`,
      );
      row?.scrollIntoView({
        block:
          pendingScrollRowId === "agent-custom-models" ||
          pendingScrollRowId === "agent-provider-tabs" ||
          pendingScrollRowId === "personal-dictionary"
            ? "start"
            : "center",
      });
      setPendingScrollRowId(null);
    });

    return () => cancelAnimationFrame(frameId);
  }, [pendingScrollRowId, activeSection]);

  const handleSolarModeChange = (level: SolarModeLevel) => {
    setSolarModeLevel(level);
    broadcastSettingsChanged();
  };
  const handleEditorFontSizeChange = (fontSize: number) => {
    setEditorFontSize(fontSize);
    broadcastSettingsChanged();
  };
  const handleEditorColorSchemeChange = (scheme: EditorColorScheme) => {
    setEditorColorScheme(scheme);
    broadcastSettingsChanged();
  };
  const resetMarkdownPreviewThemes = () => {
    setMarkdownPreviewTheme(GITHUB_LIGHT_MARKDOWN_THEME_ID);
    setMarkdownPreviewLightTheme(GITHUB_LIGHT_MARKDOWN_THEME_ID);
    setMarkdownPreviewDarkTheme(GITHUB_DARK_MARKDOWN_THEME_ID);
  };
  const handleChooseMarkdownThemeDirectory = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Choose Typora Theme Folder",
      defaultPath:
        markdownThemeDirectory ?? resolvedMarkdownThemeDirectory ?? undefined,
    });
    if (typeof selected !== "string") return;
    setMarkdownThemeDirectoryDraft(selected);
    setMarkdownThemeDirectory(selected);
    resetMarkdownPreviewThemes();
    broadcastSettingsChanged();
  };
  const handleClearMarkdownThemeDirectory = () => {
    setMarkdownThemeDirectoryDraft("");
    setMarkdownThemeDirectory(null);
    resetMarkdownPreviewThemes();
    broadcastSettingsChanged();
  };
  const handleLoadTyporaThemesChange = (enabled: boolean) => {
    setMarkdownLoadTyporaThemes(enabled);
    broadcastSettingsChanged();
  };
  const commitMarkdownThemeDirectoryDraft = () => {
    const nextDirectory = markdownThemeDirectoryDraft.trim();
    const currentDirectory =
      markdownThemeDirectory ?? resolvedMarkdownThemeDirectory ?? "";
    if (nextDirectory === currentDirectory) return;
    setMarkdownThemeDirectory(nextDirectory || null);
    resetMarkdownPreviewThemes();
    broadcastSettingsChanged();
  };
  const handleSeparateMarkdownThemesChange = (enabled: boolean) => {
    setMarkdownSeparateLightDarkThemes(enabled);
    broadcastSettingsChanged();
  };
  const saveGlobalAgentPrompt = () => {
    if (globalPromptDraft === null) return;
    // Preserve unrelated settings saved in another window while editing.
    void useSettingsStore.persist.rehydrate();
    setGlobalAgentPrompt(globalPromptDraft);
    setGlobalPromptDraft(null);
    broadcastSettingsChanged();
  };
  const findShortcutConflict = (
    actionId: KeyboardShortcutActionId,
    binding: string,
  ) => {
    const conflict = activeShortcuts.find(
      (action) =>
        action.id !== actionId &&
        resolveKeyboardShortcut(keyboardShortcutOverrides, action.id) ===
          binding,
    );
    return conflict ? `Already used by ${conflict.label}.` : null;
  };
  const handleShortcutCapture = (
    actionId: KeyboardShortcutActionId,
    binding: string | null,
  ) => {
    if (binding !== null) {
      const message =
        validateKeyboardShortcut(binding) ??
        findShortcutConflict(actionId, binding);
      if (message) {
        setShortcutError({ actionId, message });
        return;
      }
    }

    setKeyboardShortcut(actionId, binding);
    setRecordingShortcut(null);
    setShortcutError(null);
    broadcastSettingsChanged();
  };
  const handleShortcutReset = (actionId: KeyboardShortcutActionId) => {
    const message = findShortcutConflict(
      actionId,
      getDefaultKeyboardShortcut(actionId),
    );
    if (message) {
      setShortcutError({ actionId, message });
      return;
    }
    resetKeyboardShortcut(actionId);
    if (recordingShortcut === actionId) setRecordingShortcut(null);
    setShortcutError(null);
    broadcastSettingsChanged();
  };
  const handleShortcutResetAll = () => {
    // Reset only the shortcuts shown here. Disabled extensions retain their bindings.
    const remaining = { ...keyboardShortcutOverrides };
    for (const action of activeShortcuts) delete remaining[action.id];
    useSettingsStore.setState({ keyboardShortcutOverrides: remaining });
    setRecordingShortcut(null);
    setShortcutError(null);
    broadcastSettingsChanged();
  };
  const handleCatDisplayModeChange = (mode: CatDisplayMode) => {
    setCatDisplayMode(mode);
    broadcastSettingsChanged();
  };
  const handleCatStaticDisplayChange = (display: CatStaticDisplay) => {
    setCatStaticDisplay(display);
    broadcastSettingsChanged();
  };
  const handleCatCustomTextChange = (text: string) => {
    setCatCustomText(text);
    broadcastSettingsChanged();
  };
  const handleCatDisplayTimezoneChange = (timezone: CatDisplayTimezone) => {
    setCatDisplayTimezone(timezone);
    broadcastSettingsChanged();
  };
  const handleCatCountdownPrecisionChange = (
    precision: CatCountdownPrecision,
  ) => {
    setCatCountdownPrecision(precision);
    broadcastSettingsChanged();
  };
  const handleSearchMatchClick = (setting: SearchMatch) => {
    if (setting.id.startsWith("agent-claude-")) selectAgentProvider("claude");
    if (setting.id.startsWith("agent-codex-")) selectAgentProvider("codex");
    if (setting.id.startsWith("agent-pi-")) selectAgentProvider("pi");
    if (setting.id.startsWith("agent-antigravity-"))
      selectAgentProvider("antigravity");
    if (
      setting.id === "agent-custom-models" &&
      ((agentProvider !== "claude" && agentProvider !== "codex") ||
        !enabledProviders[agentProvider])
    ) {
      selectAgentProvider(
        !enabledProviders.codex && enabledProviders.claude ? "claude" : "codex",
      );
    }
    setActiveSection(setting.section);
    setPendingScrollRowId(
      setting.id === "agent-custom-models" &&
        !enabledProviders.codex &&
        !enabledProviders.claude
        ? "agent-provider-tabs"
        : (setting.scrollRowId ?? setting.id),
    );
  };

  return (
    <TooltipProvider>
      <div className="grid h-screen min-h-0 grid-cols-[200px_minmax(0,1fr)] bg-background text-foreground">
        <aside className="flex min-h-0 flex-col">
          <div
            className="h-12 w-full shrink-0"
            data-window-drag-region
            aria-hidden="true"
          />
          <div className="px-3 pb-2">
            <SettingsInput
              inputRef={searchInputRef}
              type="search"
              aria-label="Search settings"
              placeholder="Search settings"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              inputClassName="[&::-webkit-search-cancel-button]:appearance-none"
              startActions={
                <SearchIcon
                  aria-hidden="true"
                  className="ml-1.5 size-3.5 text-muted-foreground"
                />
              }
              endActions={
                searchQuery && (
                  <SettingsInputAction
                    iconOnly
                    aria-label="Clear search"
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    <XIcon />
                  </SettingsInputAction>
                )
              }
            />
          </div>
          <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto pb-2">
            <nav className="space-y-3 px-3">
              {groups.map(({ title, sections }) => {
                const visible = normalizedSearchQuery
                  ? sections.filter(
                      ({ id }) => searchMatchesBySection.get(id)?.length,
                    )
                  : sections;
                if (!visible.length) return null;
                return (
                  <div key={title}>
                    <h2 className="px-2 pb-1 font-medium text-[11px] text-muted-foreground/80 leading-4">
                      {title}
                    </h2>
                    <div className="space-y-0.5">
                      {visible.map((section) => {
                        const matches =
                          searchMatchesBySection.get(section.id) ?? [];
                        return (
                          <SectionButton
                            key={section.id}
                            section={section}
                            active={activeSection === section.id}
                            searchQuery={normalizedSearchQuery}
                            matches={matches}
                            onClick={() => {
                              setActiveSection(section.id);
                              setPendingScrollRowId(null);
                              if (contentScrollRef.current)
                                contentScrollRef.current.scrollTop = 0;
                            }}
                            onMatchClick={(id) => {
                              const setting = matches.find(
                                (match) => match.id === id,
                              );
                              if (setting) handleSearchMatchClick(setting);
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </nav>
          </div>
        </aside>

        <main className="flex min-h-0 flex-col pb-2">
          <div className="flex h-10 shrink-0 items-center gap-3 pr-2 pl-2">
            <h1 className="truncate font-semibold text-sm">Settings</h1>
            <div
              data-window-drag-region
              className="min-w-0 flex-1 self-stretch"
            />
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                useOnboardingStore.setState({ completed: false, step: 0 });
                if (window.catalex) {
                  void window.catalex.invoke("rerun_setup");
                } else {
                  window.location.assign(window.location.pathname);
                }
              }}
            >
              Rerun setup
            </Button>
          </div>

          <div className="min-h-0 flex-1 pr-2">
            <div
              ref={contentScrollRef}
              className="app-scrollbar h-full min-h-0 overflow-auto rounded-panel border border-border/70 bg-muted/45 [--settings-card-bg:var(--background)] dark:bg-muted/25 dark:[--settings-card-bg:rgb(255_255_255/0.045)]"
            >
              <div className="mx-auto w-full max-w-4xl px-4 py-3.5">
                {activeSection === "appearance" && (
                  <section>
                    <div>
                      <SettingsGroup title="Display">
                        <PickerRow id="appearance-theme" title="Appearance">
                          <AppearancePicker
                            value={resolvedTheme}
                            onChange={setTheme}
                          />
                        </PickerRow>
                        <SettingsRow id="appearance-solarize" title="Solarize">
                          <SolarizeSlider
                            value={solarModeLevel}
                            onChange={handleSolarModeChange}
                          />
                        </SettingsRow>
                        <SettingsRow id="appearance-app-zoom" title="App zoom">
                          <AppZoomControl />
                        </SettingsRow>
                      </SettingsGroup>
                      <SettingsGroup title="Editor">
                        <SettingsRow
                          id="appearance-editor-minimap"
                          title="Show minimap"
                        >
                          <SettingsSwitch
                            checked={showEditorMinimap}
                            label="Show minimap"
                            onCheckedChange={(enabled) => {
                              setShowEditorMinimap(enabled);
                              broadcastSettingsChanged();
                            }}
                          />
                        </SettingsRow>
                        <PickerRow
                          id="appearance-editor-color-scheme"
                          title="Editor color scheme"
                        >
                          <EditorColorSchemePicker
                            value={editorColorScheme}
                            onChange={handleEditorColorSchemeChange}
                          />
                        </PickerRow>
                        <SettingsRow
                          id="appearance-editor-font-size"
                          title="Editor font size"
                        >
                          <EditorFontSizeDropdown
                            value={editorFontSize}
                            onValueChange={handleEditorFontSizeChange}
                          />
                        </SettingsRow>
                      </SettingsGroup>
                      <SettingsGroup title="Workspace themes">
                        {WORKSPACE_MODES.map(({ id, label }) => (
                          <SettingsRow
                            key={id}
                            id={`appearance-mode-theme-${id}`}
                            title={`${label} theme`}
                          >
                            <SettingsDropdown
                              ariaLabel={`${label} theme`}
                              value={modeThemes[id]}
                              options={UI_THEME_OPTIONS}
                              onChange={(value) =>
                                setWorkspaceModeTheme(id, value)
                              }
                            />
                          </SettingsRow>
                        ))}
                      </SettingsGroup>
                      <SettingsGroup title="Tooltips">
                        <SettingsRow
                          id="appearance-show-tooltips"
                          title="Show tooltips"
                          help="Hover over the zoom field to test this setting."
                        >
                          <SettingsSwitch
                            checked={showTooltips}
                            label="Show tooltips"
                            onCheckedChange={(enabled) => {
                              setShowTooltips(enabled);
                              broadcastSettingsChanged();
                            }}
                          />
                        </SettingsRow>
                        <SettingsRow
                          id="appearance-tooltip-delay"
                          title="Hover delay"
                          status={tooltipHoverDelay ? "400 ms" : "Immediate"}
                        >
                          <SettingsSwitch
                            checked={tooltipHoverDelay}
                            label="Tooltip hover delay"
                            onCheckedChange={(enabled) => {
                              setTooltipHoverDelay(enabled);
                              broadcastSettingsChanged();
                            }}
                          />
                        </SettingsRow>
                      </SettingsGroup>
                    </div>
                  </section>
                )}

                {activeSection === "cat" && (
                  <section>
                    <SettingsGroup title="Cat">
                      <SettingsRow id="cat-display" title="Display">
                        <SettingsDropdown
                          value={catDisplayMode}
                          options={CAT_MODE_OPTIONS}
                          onChange={handleCatDisplayModeChange}
                        />
                      </SettingsRow>
                      {catDisplayMode === "ccfddl" ? (
                        <>
                          <SettingsRow
                            id="cat-conference-deadline"
                            title="Conference deadline"
                          >
                            <ConferenceDeadlinePicker
                              onChange={broadcastSettingsChanged}
                            />
                          </SettingsRow>
                          <SettingsRow id="cat-time-zone" title="Time zone">
                            <div className="ml-auto flex min-w-0 flex-col items-end gap-1">
                              <SettingsDropdown
                                value={catDisplayTimezone}
                                options={CAT_TIMEZONE_OPTIONS}
                                onChange={handleCatDisplayTimezoneChange}
                              />
                              <span className="max-w-sm truncate text-muted-foreground text-xs">
                                {formatDeadlinePreview(
                                  catSelectedCcfddlDeadline,
                                  catDisplayTimezone,
                                )}
                              </span>
                            </div>
                          </SettingsRow>
                          <SettingsRow id="cat-countdown" title="Countdown">
                            <SettingsDropdown
                              value={catCountdownPrecision}
                              options={CAT_COUNTDOWN_OPTIONS}
                              onChange={handleCatCountdownPrecisionChange}
                            />
                          </SettingsRow>
                        </>
                      ) : (
                        <>
                          <SettingsRow id="cat-static-text" title="Static text">
                            <SettingsDropdown
                              value={catStaticDisplay}
                              options={CAT_STATIC_OPTIONS}
                              onChange={handleCatStaticDisplayChange}
                            />
                          </SettingsRow>
                          {catStaticDisplay === "custom" ? (
                            <SettingsRow
                              id="cat-custom-text"
                              title="Custom text"
                            >
                              <SettingsInput
                                aria-label="Custom cat text"
                                className="w-56"
                                maxLength={28}
                                onChange={(event) =>
                                  handleCatCustomTextChange(event.target.value)
                                }
                                value={catCustomText}
                              />
                            </SettingsRow>
                          ) : null}
                        </>
                      )}
                      <SettingsRow id="cat-preview" title="Preview">
                        <span className="ml-auto truncate">{catPreview}</span>
                      </SettingsRow>
                    </SettingsGroup>
                  </section>
                )}

                {activeSection === "agent" && (
                  <section>
                    <div>
                      <section
                        aria-label="Providers"
                        data-settings-row-id="agent-provider-tabs"
                      >
                        <SettingsGroup
                          title="Providers"
                          headerSlot={
                            <SettingsTabBar
                              label="Agent provider"
                              id="agent"
                              panelId="agent-provider-panel"
                              value={agentProvider}
                              onChange={selectAgentProvider}
                              options={PROVIDER_ORDER.map((provider) => ({
                                value: provider,
                                label: (
                                  <>
                                    <span>
                                      {getOptionLabel(AGENT_OPTIONS, provider)}
                                    </span>
                                    <span
                                      aria-hidden={enabledProviders[provider]}
                                      className={cn(
                                        "inline-flex shrink-0 overflow-hidden transition-[width,opacity] duration-[180ms] ease-out motion-reduce:transition-none",
                                        enabledProviders[provider]
                                          ? "w-0 opacity-0"
                                          : "w-7 opacity-100",
                                      )}
                                    >
                                      <span className="ml-1.5 shrink-0 rounded bg-muted px-1 py-0.5 font-medium text-[9px] text-muted-foreground leading-none">
                                        Off
                                      </span>
                                    </span>
                                  </>
                                ),
                              }))}
                            />
                          }
                        >
                          <div
                            role="tabpanel"
                            id="agent-provider-panel"
                            aria-labelledby={`agent-tab-${agentProvider}`}
                          >
                            <ProviderToggle provider={agentProvider} />
                            <div
                              hidden={!enabledProviders[agentProvider]}
                              className="border-border/45 border-t"
                            >
                              <ProviderSettings
                                provider={agentProvider}
                                status={
                                  agentProvider === "antigravity"
                                    ? antigravity.status
                                    : undefined
                                }
                                model={
                                  {
                                    claude: {
                                      value: defaultClaudeModel,
                                      options: claudeModelOptions,
                                      disabled: !discoveredClaudeModels.length,
                                      onChange: setDefaultClaudeModel,
                                    },
                                    codex: {
                                      value: defaultCodexModel,
                                      options: codexModelOptions,
                                      onChange: setDefaultCodexModel,
                                    },
                                    pi: {
                                      value: defaultPiModel,
                                      options: piModelOptions,
                                      disabled: pi.modelsStatus !== "ready",
                                      onChange: setDefaultPiModel,
                                    },
                                    antigravity: agy.model,
                                  }[agentProvider]
                                }
                                effort={
                                  agentProvider === "antigravity"
                                    ? agy.effort
                                    : undefined
                                }
                              />
                              {agentProvider !== "pi" && cliRow}
                              {agentProvider === "claude" && (
                                <>
                                  {claudeModelsStatus !== "ready" && (
                                    <div
                                      className="px-4 pb-3 text-muted-foreground text-xs"
                                      role={
                                        claudeModelsStatus === "error"
                                          ? "alert"
                                          : "status"
                                      }
                                    >
                                      {claudeModelsStatus === "error"
                                        ? claudeModelsError
                                        : "Loading Claude models…"}
                                      {claudeModelsStatus === "error" && (
                                        <SettingsUtility
                                          className="ml-2"
                                          onClick={() =>
                                            void refreshClaudeModels()
                                          }
                                        >
                                          Retry
                                        </SettingsUtility>
                                      )}
                                    </div>
                                  )}
                                  {claudeEffortOptions.length > 0 && (
                                    <SettingsRow
                                      id="agent-claude-effort"
                                      title="Effort"
                                    >
                                      <AgentEffortSlider
                                        provider="claude"
                                        ariaLabel="Effort"
                                        value={defaultClaudeEffortLevel}
                                        options={claudeEffortOptions}
                                        disabled={
                                          discoveredClaudeModels.length === 0
                                        }
                                        onChange={setDefaultClaudeEffortLevel}
                                      />
                                    </SettingsRow>
                                  )}
                                </>
                              )}
                              {agentProvider === "codex" && (
                                <SettingsRow
                                  id="agent-codex-reasoning"
                                  title="Reasoning"
                                >
                                  <AgentEffortSlider
                                    provider="codex"
                                    ariaLabel="Reasoning"
                                    value={defaultCodexReasoningEffort}
                                    options={codexReasoningOptions}
                                    onChange={setDefaultCodexReasoningEffort}
                                  />
                                </SettingsRow>
                              )}
                              {agentProvider === "pi" && (
                                <>
                                  {piPathSettings.map((field) => (
                                    <SettingsRow
                                      key={field.id}
                                      id={field.id}
                                      title={field.title}
                                    >
                                      <SettingsDropdown {...field.dropdown} />
                                    </SettingsRow>
                                  ))}
                                  {cliRow}
                                  {(pi.error || pi.modelsError) && (
                                    <SettingsNotice tone="error">
                                      <span role="alert">
                                        {pi.error ?? pi.modelsError}
                                      </span>
                                    </SettingsNotice>
                                  )}
                                  {piEffortOptions.length > 0 && (
                                    <SettingsRow
                                      id="agent-pi-reasoning"
                                      title="Reasoning"
                                    >
                                      <AgentEffortSlider
                                        provider="pi"
                                        ariaLabel="Reasoning"
                                        value={
                                          piEffort ?? defaultPiReasoningEffort
                                        }
                                        options={piEffortOptions.map(
                                          (value) => ({
                                            value,
                                            label: codexEffortLabel(value),
                                          }),
                                        )}
                                        onChange={setDefaultPiReasoningEffort}
                                      />
                                    </SettingsRow>
                                  )}
                                </>
                              )}
                              {agentProvider === "antigravity" && (
                                <ProviderSetupStatus setup={antigravity} />
                              )}
                              {(agentProvider === "claude" ||
                                agentProvider === "codex") && (
                                <div
                                  data-settings-row-id="agent-custom-models"
                                  className="grid grid-cols-[minmax(6rem,0.36fr)_minmax(0,1fr)] gap-x-4 border-border/45 border-t"
                                >
                                  <div className="pt-3 text-foreground text-sm">
                                    Legacy models
                                  </div>
                                  <CustomModelSettings
                                    key={agentProvider}
                                    provider={agentProvider}
                                  />
                                </div>
                              )}
                              <ProviderPermissionSettings
                                provider={agentProvider}
                              />
                            </div>
                          </div>
                        </SettingsGroup>
                      </section>
                      {hasEnabledAgent && (
                        <SettingsGroup title="Approval mode">
                          <SettingsRow id="agent-default-mode" title="Default">
                            <SettingsDropdown
                              ariaLabel="Default approval mode"
                              value={defaultAgentExecutionMode}
                              options={AGENT_MODE_OPTIONS}
                              onChange={(mode) => {
                                setDefaultAgentExecutionMode(mode);
                                broadcastSettingsChanged();
                              }}
                            />
                          </SettingsRow>
                        </SettingsGroup>
                      )}
                      <SettingsGroup
                        title="Prompts"
                        bare
                        headerSlot={
                          <SettingsTabBar
                            label="Instructions role"
                            id="agent-instructions"
                            panelId="agent-instructions-panel"
                            value={appInstructionsRole}
                            onChange={setAppInstructionsRole}
                            options={PROJECT_ROLE_TABS}
                          />
                        }
                      >
                        <div
                          role="tabpanel"
                          id="agent-instructions-panel"
                          aria-labelledby={`agent-instructions-tab-${appInstructionsRole}`}
                        >
                          {hasEnabledAgent ? (
                            <>
                              <div
                                data-settings-row-id="agent-app-instructions"
                                className="scroll-mt-4"
                              >
                                <SettingsGroup>
                                  <SettingsRow
                                    title="App instructions"
                                    titleAction={
                                      <SettingsHelpTip
                                        label="About app instructions"
                                        content="Sent by the app to every chat. Not editable."
                                      />
                                    }
                                  >
                                    <SettingsAction
                                      aria-expanded={appInstructionsOpen}
                                      aria-label={`${appInstructionsOpen ? "Hide" : "Show"} app instructions`}
                                      onClick={() =>
                                        setAppInstructionsOpen((open) => !open)
                                      }
                                    >
                                      {appInstructionsOpen ? "Hide" : "Show"}
                                    </SettingsAction>
                                  </SettingsRow>
                                  {appInstructionsOpen ? (
                                    <div className="border-border/45 border-t pt-2.5 pb-3">
                                      <Textarea
                                        data-settings-instructions=""
                                        aria-label="App instructions"
                                        className="max-h-96 min-h-36 resize-y border-border/45 bg-transparent font-mono text-xs shadow-none focus:border-border/45 dark:bg-transparent"
                                        readOnly
                                        value={
                                          appInstructions?.provider ===
                                            agentProvider &&
                                          appInstructions.role ===
                                            appInstructionsRole
                                            ? appInstructions.text
                                            : ""
                                        }
                                      />
                                    </div>
                                  ) : null}
                                </SettingsGroup>
                              </div>
                              <SettingsGroup
                                title="Global instructions"
                                titleAction={
                                  <div className="flex flex-1 items-center gap-1.5 pl-1.5">
                                    <SettingsHelpTip
                                      label="About global instructions"
                                      content={
                                        reviewerInstructions
                                          ? "Used in Duet review requests."
                                          : "Added after the app instructions."
                                      }
                                    />
                                    <div className="ml-auto flex items-center gap-2">
                                      {globalPromptDraft !== null ? (
                                        <>
                                          <SettingsUtility
                                            onClick={() =>
                                              setGlobalPromptDraft(
                                                reviewerInstructions
                                                  ? DEFAULT_REVIEWER_AGENT_PROMPT
                                                  : DEFAULT_AGENT_MD,
                                              )
                                            }
                                          >
                                            Reset
                                          </SettingsUtility>
                                          <SettingsAction
                                            variant="default"
                                            aria-label="Save global instructions"
                                            onClick={saveGlobalAgentPrompt}
                                          >
                                            Save
                                          </SettingsAction>
                                        </>
                                      ) : (
                                        <SettingsAction
                                          aria-label="Edit global instructions"
                                          onClick={() => {
                                            setGlobalPromptDraft(
                                              globalAgentPrompt,
                                            );
                                            globalPromptInput.current?.focus();
                                          }}
                                        >
                                          Edit
                                        </SettingsAction>
                                      )}
                                    </div>
                                  </div>
                                }
                              >
                                <div
                                  data-settings-row-id="agent-global-instructions"
                                  className="scroll-mt-4 py-3"
                                >
                                  <Textarea
                                    ref={globalPromptInput}
                                    data-settings-instructions=""
                                    aria-label="Global agent instructions"
                                    className={cn(
                                      "max-h-96 min-h-36 resize-y font-mono text-xs shadow-none",
                                      globalPromptDraft === null
                                        ? "border-border/45 bg-transparent focus:border-border/45 dark:bg-transparent"
                                        : "bg-background",
                                    )}
                                    readOnly={globalPromptDraft === null}
                                    value={
                                      globalPromptDraft ?? globalAgentPrompt
                                    }
                                    onChange={(event) => {
                                      if (globalPromptDraft !== null)
                                        setGlobalPromptDraft(
                                          event.target.value,
                                        );
                                    }}
                                  />
                                </div>
                              </SettingsGroup>
                            </>
                          ) : (
                            <SettingsGroup>
                              <p
                                role="status"
                                className="py-5 text-muted-foreground text-sm"
                              >
                                No agent is enabled.
                              </p>
                            </SettingsGroup>
                          )}
                          <PromptLibrarySettings
                            key={appInstructionsRole}
                            mode={appInstructionsRole}
                          />
                        </div>
                      </SettingsGroup>
                    </div>
                  </section>
                )}

                {activeSection === "keyboard" && (
                  <section>
                    <div className="flex items-start justify-between gap-4 px-1 pb-1">
                      <div>
                        <h2 className="font-semibold text-sm">
                          Keyboard shortcuts
                        </h2>
                        <p className="mt-0.5 max-w-xl text-muted-foreground text-xs">
                          Select a shortcut, then press a new key combination.
                          Press Escape to cancel or Backspace to unassign it.
                        </p>
                      </div>
                      <SettingsAction
                        className="shrink-0 gap-1.5"
                        disabled={
                          !activeShortcuts.some(
                            ({ id }) => id in keyboardShortcutOverrides,
                          )
                        }
                        onClick={handleShortcutResetAll}
                      >
                        <RotateCcwIcon className="size-3" />
                        Reset all
                      </SettingsAction>
                    </div>
                    {KEYBOARD_SHORTCUT_GROUPS.map((group) => (
                      <SettingsGroup key={group} title={group}>
                        {activeShortcuts
                          .filter((action) => action.group === group)
                          .map((action) => {
                            const isCustomized =
                              Object.prototype.hasOwnProperty.call(
                                keyboardShortcutOverrides,
                                action.id,
                              );
                            return (
                              <SettingsRow
                                id={`keyboard-${action.id}`}
                                key={action.id}
                                title={action.label}
                                secondary={
                                  isCustomized ? (
                                    <SettingsIconAction
                                      title={`Reset to ${formatKeyboardShortcut(action.defaultBinding)}`}
                                      aria-label={`Reset ${action.label} shortcut`}
                                      onClick={() =>
                                        handleShortcutReset(action.id)
                                      }
                                    >
                                      <RotateCcwIcon className="size-3.5" />
                                    </SettingsIconAction>
                                  ) : undefined
                                }
                              >
                                <ShortcutRecorder
                                  actionId={action.id}
                                  binding={resolveKeyboardShortcut(
                                    keyboardShortcutOverrides,
                                    action.id,
                                  )}
                                  error={
                                    shortcutError?.actionId === action.id
                                      ? shortcutError.message
                                      : null
                                  }
                                  isRecording={recordingShortcut === action.id}
                                  label={action.label}
                                  onCancel={() => {
                                    setRecordingShortcut(null);
                                    setShortcutError(null);
                                  }}
                                  onCapture={handleShortcutCapture}
                                  onStart={(actionId) => {
                                    setRecordingShortcut(actionId);
                                    setShortcutError(null);
                                  }}
                                />
                              </SettingsRow>
                            );
                          })}
                      </SettingsGroup>
                    ))}
                  </section>
                )}

                {activeSection === "rendering" && (
                  <section>
                    <div>
                      <SettingsGroup title="LaTeX defaults">
                        <SettingsRow
                          id="auto-compile"
                          title="Auto compile for new projects"
                        >
                          <SettingsSwitch
                            checked={defaultAutoCompile}
                            label="Auto compile for new projects"
                            onCheckedChange={setDefaultAutoCompile}
                          />
                        </SettingsRow>
                        <SettingsRow id="compiler-backend" title="Backend">
                          <SettingsDropdown
                            technical
                            value={compilerBackend}
                            options={COMPILER_OPTIONS}
                            onChange={setCompilerBackend}
                          />
                        </SettingsRow>
                        <LatexInstallationControl />
                        <SettingsRow id="compiler-engine" title="Engine">
                          <SettingsDropdown
                            technical
                            value={compilerEngine}
                            options={COMPILER_ENGINE_OPTIONS}
                            onChange={setCompilerEngine}
                          />
                        </SettingsRow>
                      </SettingsGroup>
                      <SettingsGroup title="Markdown">
                        <SettingsRow
                          id="rendering-markdown-math-engine"
                          title="Default math engine"
                        >
                          <SettingsDropdown
                            ariaLabel="Default Markdown math engine"
                            value={defaultMarkdownMathEngine}
                            options={MARKDOWN_MATH_ENGINE_OPTIONS}
                            onChange={(engine) => {
                              setDefaultMarkdownMathEngine(engine);
                              broadcastSettingsChanged();
                            }}
                          />
                        </SettingsRow>
                        <SettingsRow
                          id="rendering-markdown-load-typora-themes"
                          title="Load Typora themes"
                        >
                          <SettingsSwitch
                            checked={markdownLoadTyporaThemes}
                            label="Load Typora themes"
                            onCheckedChange={handleLoadTyporaThemesChange}
                          />
                        </SettingsRow>
                        {markdownLoadTyporaThemes ? (
                          <SettingsRow
                            id="rendering-markdown-theme-folder"
                            title="Typora theme folder"
                            secondary={
                              <SettingsUtility
                                aria-label="Reset Typora theme folder"
                                disabled={!markdownThemeDirectory}
                                onClick={handleClearMarkdownThemeDirectory}
                              >
                                Reset
                              </SettingsUtility>
                            }
                          >
                            <Hint
                              content={markdownThemeDirectoryDraft || undefined}
                            >
                              <div className="min-w-0 max-w-full">
                                <SettingsInput
                                  mono
                                  inputRef={markdownThemeDirectoryInputRef}
                                  aria-label="Typora theme folder"
                                  aria-invalid={
                                    markdownThemeFolderStatus === "error"
                                  }
                                  className="w-56"
                                  endActions={
                                    <SettingsInputAction
                                      iconOnly
                                      aria-label="Choose Typora theme folder"
                                      title="Choose Typora theme folder"
                                      onClick={() =>
                                        void handleChooseMarkdownThemeDirectory()
                                      }
                                    >
                                      <FolderOpenIcon />
                                    </SettingsInputAction>
                                  }
                                  placeholder={
                                    markdownThemeFolderStatus === "loading"
                                      ? "Finding Typora theme folder…"
                                      : markdownThemeFolderStatus === "error"
                                        ? "Folder unavailable"
                                        : ""
                                  }
                                  value={markdownThemeDirectoryDraft}
                                  onBlur={commitMarkdownThemeDirectoryDraft}
                                  onChange={(event) =>
                                    setMarkdownThemeDirectoryDraft(
                                      event.target.value,
                                    )
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                      event.currentTarget.blur();
                                    }
                                    if (event.key === "Escape") {
                                      setMarkdownThemeDirectoryDraft(
                                        markdownThemeDirectory ??
                                          resolvedMarkdownThemeDirectory ??
                                          "",
                                      );
                                      event.currentTarget.blur();
                                    }
                                  }}
                                />
                              </div>
                            </Hint>
                          </SettingsRow>
                        ) : null}
                        <SettingsRow
                          id="rendering-markdown-separate-themes"
                          title="Separate light and dark themes"
                        >
                          <SettingsSwitch
                            checked={markdownSeparateLightDarkThemes}
                            label="Separate light and dark Markdown themes"
                            onCheckedChange={handleSeparateMarkdownThemesChange}
                          />
                        </SettingsRow>
                        {markdownSeparateLightDarkThemes ? (
                          <>
                            <SettingsRow
                              id="rendering-markdown-light-theme"
                              title="Light theme"
                            >
                              <SettingsDropdown
                                value={effectiveMarkdownPreviewLightTheme}
                                options={markdownThemeOptions}
                                renderIcon={renderMarkdownThemeIcon}
                                onChange={(value) => {
                                  setMarkdownPreviewLightTheme(value);
                                  broadcastSettingsChanged();
                                }}
                              />
                            </SettingsRow>
                            <SettingsRow
                              id="rendering-markdown-dark-theme"
                              title="Dark theme"
                            >
                              <SettingsDropdown
                                value={effectiveMarkdownPreviewDarkTheme}
                                options={markdownThemeOptions}
                                renderIcon={renderMarkdownThemeIcon}
                                onChange={(value) => {
                                  setMarkdownPreviewDarkTheme(value);
                                  broadcastSettingsChanged();
                                }}
                              />
                            </SettingsRow>
                          </>
                        ) : (
                          <SettingsRow
                            id="rendering-markdown-theme"
                            title="Theme"
                          >
                            <SettingsDropdown
                              value={effectiveMarkdownPreviewTheme}
                              options={markdownThemeOptions}
                              renderIcon={renderMarkdownThemeIcon}
                              onChange={(value) => {
                                setMarkdownPreviewTheme(value);
                                broadcastSettingsChanged();
                              }}
                            />
                          </SettingsRow>
                        )}
                      </SettingsGroup>
                    </div>
                  </section>
                )}

                {activeSection === EXTENSIONS_MANAGE_SECTION_ID && (
                  <ExtensionsManage onReenabled={handleExtensionReenabled} />
                )}
                {activeExtension && !disabledId && (
                  <activeExtension.settings.Component />
                )}
                {custom && (
                  <CustomExtensionSettings
                    key={`${custom.id}:${custom.installRevision}`}
                    extension={custom}
                  />
                )}
                {activeSection === "storage" && (
                  <StorageSettings
                    requestedProject={pendingStorageProject}
                    onRequestedProjectHandled={() =>
                      setPendingStorageProject(null)
                    }
                  />
                )}
                {activeSection === "about" && (
                  <section>
                    <SettingsGroup title="Application">
                      <SettingsRow
                        id="about-version"
                        title="Version"
                        contentClassName="font-mono"
                      >
                        {version ? (
                          <button
                            type="button"
                            aria-label={`Catalex ${version} on GitHub`}
                            className="inline-flex items-center gap-1 hover:underline"
                            onClick={() =>
                              void openExternal(
                                `https://github.com/Catalex-app/Catalex/releases/tag/v${encodeURIComponent(version)}`,
                              )
                            }
                          >
                            {version}
                            <ExternalLinkIcon className="size-3.5 text-muted-foreground" />
                          </button>
                        ) : (
                          <span>Unknown</span>
                        )}
                      </SettingsRow>
                      <SettingsRow
                        id="about-update-channel"
                        title="Update channel"
                      >
                        <span>GitHub Releases</span>
                      </SettingsRow>
                      <SettingsRow
                        id="about-download"
                        title="Download updates automatically"
                      >
                        <SettingsSwitch
                          label="Download updates automatically"
                          checked={autoDownloadUpdates}
                          onCheckedChange={(value) => {
                            useSettingsStore.setState({
                              autoDownloadUpdates: value,
                            });
                            broadcastSettingsChanged();
                          }}
                        />
                      </SettingsRow>
                    </SettingsGroup>
                    <div
                      data-settings-row-id="about-updates"
                      className="mt-4 scroll-mt-4"
                    >
                      <SettingsGroup
                        title="Updates"
                        titleAction={
                          <SettingsIconAction
                            title="Check for updates"
                            aria-busy={checkingUpdate}
                            disabled={
                              checkingUpdate ||
                              updateStatus.state === "downloading" ||
                              updateStatus.state === "ready"
                            }
                            onClick={() => void checkForUpdate()}
                          >
                            <RefreshCwIcon
                              className={cn(
                                "size-3.5",
                                checkingUpdate && "animate-spin",
                              )}
                            />
                          </SettingsIconAction>
                        }
                      >
                        <div className="py-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <div
                                role="status"
                                className="min-w-0 break-words text-sm"
                              >
                                {updateStatus.state === "available"
                                  ? updateStatus.version
                                  : updateStatus.state === "skipped"
                                    ? `Skipped ${updateStatus.version}`
                                    : updateStatus.state === "up-to-date"
                                      ? "Catalex is up to date."
                                      : updateStatus.state === "error" ||
                                          updateStatus.state === "unavailable"
                                        ? updateStatus.message
                                        : updateStatus.state === "downloading"
                                          ? updateVersion
                                          : updateStatus.state === "ready"
                                            ? "Ready to install"
                                            : "Checking for updates…"}
                              </div>
                              {(updateStatus.state === "skipped" ||
                                updateStatus.state === "available") && (
                                <Button
                                  type="button"
                                  variant="link"
                                  size="sm"
                                  className="h-7 gap-1 px-0 font-normal text-muted-foreground text-xs has-[>svg]:px-0"
                                  onClick={() => void openRelease()}
                                >
                                  View release{" "}
                                  <ExternalLinkIcon className="size-3.5" />
                                </Button>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              {(updateStatus.state === "available" ||
                                updateStatus.state === "skipped") && (
                                <SettingsUtility
                                  onClick={
                                    updateStatus.state === "skipped"
                                      ? () =>
                                          unskipUpdateVersion(
                                            updateStatus.version,
                                          )
                                      : skipUpdate
                                  }
                                >
                                  {updateStatus.state === "skipped"
                                    ? "Undo skip"
                                    : "Skip this version"}
                                </SettingsUtility>
                              )}
                              <UpdateButton
                                status={updateStatus}
                                className="w-40"
                              />
                            </div>
                          </div>
                          {updateStatus.state === "available" &&
                            updateStatus.error && (
                              <SettingsNotice tone="error">
                                <span role="alert">{updateStatus.error}</span>
                              </SettingsNotice>
                            )}
                        </div>
                      </SettingsGroup>
                    </div>
                  </section>
                )}
              </div>
            </div>
          </div>
        </main>
      </div>
      <Toaster />
    </TooltipProvider>
  );
}
