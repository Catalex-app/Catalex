export const PROMPT_ICON_NAMES = [
  "spell-check",
  "pencil",
  "lightbulb",
  "list-tree",
  "search",
  "languages",
  "file-text",
  "list-checks",
  "book-open",
  "quote",
  "code",
  "calculator",
  "sparkles",
  "message-circle",
  "target",
  "wand-sparkles",
] as const;
export type PromptIconName =
  keyof typeof import("lucide-react/dynamicIconImports").default;

export interface LibraryPrompt {
  id: string;
  title: string;
  prompt: string;
  availability: "always" | "selection" | "issues";
  enabled: boolean;
  stages?: ReviewPromptStage[];
  action?: ReviewerPromptAction;
  /** Missing uses the default icon, null explicitly hides it. */
  icon?: PromptIconName | null;
}

export const PROMPT_AVAILABILITY_OPTIONS: Array<{
  value: LibraryPrompt["availability"];
  label: string;
}> = [
  { value: "always", label: "Always" },
  { value: "selection", label: "Has text selection" },
  { value: "issues", label: "Has issues" },
];

const PREVIOUS_PROMPT_LIBRARY: LibraryPrompt[] = [
  {
    id: "proofread",
    title: "Proofread",
    icon: "spell-check",
    prompt:
      "Proofread the attached text and fix spelling, grammar, and punctuation. Preserve its meaning, style, and markup.",
    availability: "always",
    enabled: true,
  },
  {
    id: "fix-issues",
    title: "Fix issues",
    icon: "wand-sparkles",
    prompt:
      "Fix the attached issues in the provided text. Preserve its intended meaning and markup, and verify the fixes.",
    availability: "issues",
    enabled: true,
  },
  {
    id: "explain-selection",
    title: "Explain selection",
    icon: "lightbulb",
    prompt:
      "Explain the selected text in plain language, including any notation or assumptions. Do not edit the document.",
    availability: "selection",
    enabled: true,
  },
  {
    id: "improve-writing",
    title: "Improve writing",
    icon: "list-tree",
    prompt:
      "Improve the clarity, flow, and structure of the attached text. Address repetition, unclear transitions, and logical gaps while preserving its meaning, technical details, citations, and markup.",
    availability: "always",
    enabled: true,
  },
];

export const DEFAULT_PROMPT_LIBRARY: LibraryPrompt[] = [
  {
    ...PREVIOUS_PROMPT_LIBRARY[3],
    icon: "spell-check",
    prompt:
      "Improve the attached text’s spelling, grammar, punctuation, clarity, flow, and structure. Preserve its intended meaning, voice, technical details, citations, and markup. Make only changes that improve the text.",
  },
  PREVIOUS_PROMPT_LIBRARY[1],
  {
    id: "review-and-comment",
    title: "Review & comment",
    icon: "message-circle",
    prompt:
      "Review the attached text for unclear reasoning, gaps, and actionable improvements. Use the create_comment tool to leave concise comments anchored to exact source passages. Keep comments focused on meaningful findings and do not edit the document. If comments cannot be created, report the findings with their locations in chat.",
    availability: "always",
    enabled: true,
  },
  {
    id: "tighten-layout",
    title: "Tighten layout",
    icon: "list-tree",
    prompt:
      "Inspect the rendered document and tighten its layout with small, targeted edits. If text is selected, focus on that passage, especially paragraph-ending lines with only one or two words. Otherwise, look for awkward breaks and avoidable page spillover across the document. Preserve meaning, citations, readability, and required formatting. Keep the existing font size and margins. Re-render when possible to check the result and report what improved.",
    availability: "always",
    enabled: true,
  },
];

// Keep the editor and storage APIs available until customization returns.
export const PROMPT_CUSTOMIZATION_ENABLED: boolean = false;

/** Release UI uses stock content, retaining only saved ordering and toggles. */
export function visiblePromptLibrary(saved: LibraryPrompt[]): LibraryPrompt[] {
  if (PROMPT_CUSTOMIZATION_ENABLED) return saved;
  return resolvePromptCatalog("author", saved);
}

const LEGACY_WRITING_DEFAULTS = [
  {
    id: "improve-clarity",
    title: "Improve clarity",
    prompt:
      "Improve the clarity and flow of the attached text. Keep its meaning, technical details, citations, and markup intact.",
    context: "auto",
    icon: "pencil",
  },
  {
    id: "review-structure",
    title: "Review structure",
    prompt:
      "Review the structure and logical flow of the attached document. Identify gaps, repetition, and unclear transitions, and suggest concrete improvements. Do not edit the document yet.",
    context: "document",
    icon: "list-tree",
  },
] as const;

/** Replace the two previous stock icons during the settings upgrade. */
export function migrateStockPromptIcons(
  library: LibraryPrompt[],
): LibraryPrompt[] {
  const previousIcons: Partial<Record<string, PromptIconName>> = {
    "improve-writing": "list-tree",
    "tighten-layout": "target",
  };
  return library.map((prompt) => {
    const previousIcon = previousIcons[prompt.id];
    if (!previousIcon || prompt.icon !== previousIcon) return prompt;
    const stock = DEFAULT_PROMPT_LIBRARY.find((item) => item.id === prompt.id);
    if (
      !stock ||
      prompt.title !== stock.title ||
      prompt.prompt !== stock.prompt ||
      prompt.availability !== stock.availability
    )
      return prompt;
    return { ...prompt, icon: stock.icon };
  });
}

/** Missing settings get defaults; an intentionally empty library stays empty. */
export function normalizePromptLibrary(value: unknown): LibraryPrompt[] {
  if (!Array.isArray(value))
    return DEFAULT_PROMPT_LIBRARY.map((prompt) => ({ ...prompt }));
  const replaceWritingDefaults =
    LEGACY_WRITING_DEFAULTS.every((original) =>
      value.some(
        (item) =>
          item &&
          item.id === original.id &&
          item.title === original.title &&
          item.prompt === original.prompt &&
          item.context === original.context &&
          item.enabled !== false &&
          (item.icon === undefined || item.icon === original.icon),
      ),
    ) &&
    !value.some(
      (item) => item?.id === "fix-issues" || item?.id === "improve-writing",
    );
  const previousEntries = replaceWritingDefaults
    ? value.map((item) =>
        item?.id === "improve-clarity"
          ? PREVIOUS_PROMPT_LIBRARY[1]
          : item?.id === "review-structure"
            ? PREVIOUS_PROMPT_LIBRARY[3]
            : item,
      )
    : value;
  // Upgrade the complete stock set in place, preserving custom cards and
  // libraries with edited, disabled, deleted, or reordered defaults.
  const stockEntries = previousEntries.filter((item) =>
    PREVIOUS_PROMPT_LIBRARY.some((original) => original.id === item?.id),
  );
  const upgradeStock =
    stockEntries.length === PREVIOUS_PROMPT_LIBRARY.length &&
    !previousEntries.some(
      (item) =>
        item?.id === "review-and-comment" || item?.id === "tighten-layout",
    ) &&
    PREVIOUS_PROMPT_LIBRARY.every((original, index) => {
      const item = stockEntries[index];
      return (
        item.id === original.id &&
        item.title === original.title &&
        item.prompt === original.prompt &&
        (item.availability ??
          (item.context === "selection" ? "selection" : "always")) ===
          original.availability &&
        item.enabled !== false &&
        (item.icon === undefined ||
          item.icon === original.icon ||
          (original.id === "improve-writing" && item.icon === "pencil"))
      );
    });
  let stockIndex = 0;
  const entries = upgradeStock
    ? previousEntries.map((item) =>
        PREVIOUS_PROMPT_LIBRARY.some((original) => original.id === item?.id)
          ? DEFAULT_PROMPT_LIBRARY[stockIndex++]
          : item,
      )
    : previousEntries;
  const ids = new Set<string>();
  return entries.flatMap((item): LibraryPrompt[] => {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      ids.has(item.id) ||
      typeof item.title !== "string" ||
      !item.title.trim() ||
      typeof item.prompt !== "string" ||
      !item.prompt.trim()
    )
      return [];
    ids.add(item.id);
    return [
      {
        id: item.id,
        title: item.title.trim(),
        prompt: item.prompt,
        availability: PROMPT_AVAILABILITY_OPTIONS.some(
          (option) => option.value === item.availability,
        )
          ? item.availability
          : item.context === "selection"
            ? "selection"
            : "always",
        enabled: item.enabled !== false,
        // Validate the saved key without loading the icon catalog at startup.
        ...(item.icon === null ||
        (typeof item.icon === "string" &&
          /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.icon))
          ? { icon: item.icon }
          : {}),
      },
    ];
  });
}

export function defaultPromptIconName(id: string): PromptIconName {
  return (
    DEFAULT_PROMPT_LIBRARY.find((item) => item.id === id)?.icon ??
    PREVIOUS_PROMPT_LIBRARY.find((item) => item.id === id)?.icon ??
    LEGACY_WRITING_DEFAULTS.find((item) => item.id === id)?.icon ??
    "bookmark"
  );
}

export function resolvePromptIcon(
  prompt: LibraryPrompt,
): PromptIconName | null {
  return prompt.icon === undefined
    ? defaultPromptIconName(prompt.id)
    : prompt.icon;
}

export type PromptMode = "author" | "reviewer";
export type ReviewPromptStage =
  | "summary"
  | "strongPoints"
  | "weakPoints"
  | "questions"
  | "feedback"
  | "assessment"
  | "review";
export type ReviewerPromptAction =
  | "check-summary"
  | "feedback"
  | "split"
  | "suggest"
  | "retry";
const pointStages: ReviewPromptStage[] = [
  "strongPoints",
  "weakPoints",
  "questions",
  "feedback",
];
export const DEFAULT_REVIEWER_PROMPTS: LibraryPrompt[] = [
  {
    id: "reviewer.summary.check",
    title: "Check summary",
    prompt: "Check your summary against the paper.",
    availability: "always",
    enabled: true,
    icon: "list-checks",
    stages: ["summary"],
    action: "check-summary",
  },
  {
    id: "reviewer.feedback",
    title: "Get feedback",
    prompt: "Discuss your draft with the assistant.",
    availability: "always",
    enabled: true,
    icon: "message-circle",
    stages: pointStages,
    action: "feedback",
  },
  {
    id: "reviewer.split",
    title: "Split",
    prompt: "Separate this draft into individual points.",
    availability: "always",
    enabled: true,
    icon: "list-tree",
    stages: ["strongPoints", "weakPoints", "questions"],
    action: "split",
  },
  {
    id: "reviewer.suggest",
    title: "Find gaps",
    prompt: "Find additional points to consider.",
    availability: "always",
    enabled: true,
    icon: "search",
    stages: ["strongPoints", "weakPoints", "questions"],
    action: "suggest",
  },
  {
    id: "reviewer.retry",
    title: "Retry response",
    prompt: "Retry the interrupted response.",
    availability: "always",
    enabled: true,
    icon: "message-circle",
    stages: pointStages,
    action: "retry",
  },
];

/** Built-in content and action routing stay fixed. Only order and toggles are saved preferences. */
export function resolvePromptCatalog(
  mode: PromptMode,
  saved: unknown,
): LibraryPrompt[] {
  const defaults =
    mode === "author" ? DEFAULT_PROMPT_LIBRARY : DEFAULT_REVIEWER_PROMPTS;
  const remaining = new Map(defaults.map((item) => [item.id, item]));
  const ordered: LibraryPrompt[] = [];
  for (const item of Array.isArray(saved) ? saved : []) {
    const stock = remaining.get(item?.id);
    if (!stock) continue;
    remaining.delete(stock.id);
    ordered.push({ ...stock, enabled: item.enabled !== false });
  }
  return [
    ...ordered,
    ...Array.from(remaining.values(), (item) => ({ ...item })),
  ];
}

export interface PromptCatalogSnapshot {
  mode: PromptMode;
  revision: number;
  prompts: LibraryPrompt[];
}
export type PromptCatalogChange =
  | { id: string; enabled: boolean }
  | { id: string; direction: -1 | 1 };
export function changePromptCatalog(
  prompts: LibraryPrompt[],
  change: PromptCatalogChange,
): LibraryPrompt[] {
  const next = prompts.map((item) => ({ ...item }));
  const index = next.findIndex((item) => item.id === change.id);
  if (index < 0) throw new Error("Unknown prompt.");
  if ("enabled" in change && typeof change.enabled === "boolean")
    next[index].enabled = change.enabled;
  else if (
    "direction" in change &&
    (change.direction === -1 || change.direction === 1)
  ) {
    const target = index + change.direction;
    if (target >= 0 && target < next.length)
      [next[index], next[target]] = [next[target], next[index]];
  } else throw new Error("Invalid prompt change.");
  return next;
}
