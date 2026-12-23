import { REVIEW_STEPS } from "@/lib/reviewer-workflow";
import {
  usePromptLibrary,
  updatePromptLibrary,
} from "@/stores/prompt-library-store";
import type { PromptMode } from "../../../prompt-library";
import { useEffect, useRef, useState } from "react";
import {
  type LucideIcon,
  PencilIcon,
  Trash2Icon,
  ImageIcon,
  BanIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  libraryPromptIcon,
  loadPromptIconNames,
  promptIcon,
  promptIconLabel,
} from "@/lib/prompt-icons";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import {
  defaultPromptIconName,
  PROMPT_CUSTOMIZATION_ENABLED,
  PROMPT_AVAILABILITY_OPTIONS,
  PROMPT_ICON_NAMES,
  resolvePromptIcon,
  type LibraryPrompt,
  type PromptIconName,
} from "@/lib/prompt-library";
import { useSettingsStore } from "@/stores/settings-store";
import { cn } from "@/lib/utils";
import { SettingsDropdown } from "./settings-dropdown";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import {
  SettingsListItem,
  SettingsEmptyState,
  SettingsIconAction,
  SettingsInput,
  SettingsAction,
  SettingsUtility,
} from "./settings-primitives";

const ICONS_PER_PAGE = 36;

export function PromptLibrarySettings({ mode }: { mode: PromptMode }) {
  const prompts = usePromptLibrary(mode);
  const save = (prompt: LibraryPrompt) =>
    void updatePromptLibrary(mode, { id: prompt.id, enabled: prompt.enabled });
  const remove = useSettingsStore((state) => state.deleteLibraryPrompt);
  const [drag, setDrag] = useState<{ id: string; over?: string } | null>(null);
  const movingRef = useRef(false);
  const [moving, setMoving] = useState(false);
  async function move(from: number, to: number) {
    if (
      movingRef.current ||
      from < 0 ||
      to < 0 ||
      to >= prompts.length ||
      from === to
    )
      return;
    const id = prompts[from].id;
    // The catalog persists one adjacent move at a time.
    const direction = to < from ? -1 : 1;
    movingRef.current = true;
    setMoving(true);
    try {
      for (let index = from; index !== to; index += direction) {
        if (!(await updatePromptLibrary(mode, { id, direction }))) break;
      }
    } finally {
      movingRef.current = false;
      setMoving(false);
    }
  }
  const [draft, setDraft] = useState<LibraryPrompt | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [iconSearch, setIconSearch] = useState("");
  const [browseIcons, setBrowseIcons] = useState(false);
  const [iconPage, setIconPage] = useState(0);
  const [iconCatalog, setIconCatalog] = useState<PromptIconName[] | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const selectedIcon = draft ? resolvePromptIcon(draft) : null;
  const DraftIcon = draft ? libraryPromptIcon(draft) : undefined;
  const DefaultIcon = draft
    ? promptIcon(defaultPromptIconName(draft.id))
    : null;
  const query = iconSearch
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, " ");
  const showCatalog = browseIcons || query !== "";
  useEffect(() => {
    if (!iconPickerOpen || !showCatalog || iconCatalog) return;
    let active = true;
    loadPromptIconNames().then(
      (names) => {
        if (active) setIconCatalog(names);
      },
      () => {
        if (active) setCatalogFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [iconPickerOpen, showCatalog, iconCatalog]);
  const matchingIcons = (
    showCatalog ? (iconCatalog ?? []) : PROMPT_ICON_NAMES
  ).filter(
    (name) =>
      name.replace(/-/g, " ").includes(query) ||
      promptIconLabel(name).toLowerCase().includes(query),
  );
  const pageCount = Math.ceil(matchingIcons.length / ICONS_PER_PAGE);
  const visibleIcons = matchingIcons.slice(
    iconPage * ICONS_PER_PAGE,
    (iconPage + 1) * ICONS_PER_PAGE,
  );

  return (
    <div
      data-settings-row-id="agent-prompt-library"
      className="mt-4 scroll-mt-4"
    >
      <SettingsGroup
        title="Prompt library"
        titleAction={
          PROMPT_CUSTOMIZATION_ENABLED ? (
            <SettingsAction
              disabled={Boolean(draft)}
              onClick={() => {
                setDeleteId(null);
                setDraft({
                  id: crypto.randomUUID(),
                  title: "",
                  prompt: "",
                  availability: "always",
                  enabled: true,
                });
              }}
            >
              Add prompt
            </SettingsAction>
          ) : undefined
        }
      >
        {prompts.map((prompt, index) => {
          const subtitle =
            prompt.stages
              ?.map(
                (stage) =>
                  REVIEW_STEPS.find((step) => step.id === stage)?.label,
              )
              .join(" · ") ??
            PROMPT_AVAILABILITY_OPTIONS.find(
              (option) => option.value === prompt.availability,
            )?.label;
          return (
            <div
              key={prompt.id}
              data-library-prompt-id={prompt.id}
              className="border-border/45 border-t text-sm first:border-t-0"
            >
              <SettingsListItem
                title={prompt.title}
                icon={libraryPromptIcon(prompt) as LucideIcon | undefined}
                subtitle={subtitle}
                switchLabel={`Enable ${prompt.title}`}
                checked={prompt.enabled}
                onCheckedChange={(enabled) => {
                  save({ ...prompt, enabled });
                  setDraft((current) =>
                    current?.id === prompt.id
                      ? { ...current, enabled }
                      : current,
                  );
                }}
                reorder={{
                  index,
                  disabled: moving,
                  active: !!drag,
                  target: drag?.over === prompt.id && drag.id !== prompt.id,
                  start: () => setDrag({ id: prompt.id }),
                  hover: () => {
                    if (drag && drag.over !== prompt.id)
                      setDrag({ ...drag, over: prompt.id });
                  },
                  leave: () => {
                    if (drag?.over === prompt.id) setDrag({ id: drag.id });
                  },
                  end: () => setDrag(null),
                  drop: () => {
                    setDrag(null);
                    void move(
                      prompts.findIndex((item) => item.id === drag?.id),
                      index,
                    );
                  },
                  move: (to) => void move(index, to),
                }}
                action={
                  PROMPT_CUSTOMIZATION_ENABLED &&
                  (deleteId === prompt.id ? (
                    <>
                      <SettingsAction
                        variant="destructive"
                        onClick={() => {
                          remove(prompt.id);
                          setDeleteId(null);
                        }}
                      >
                        Delete
                      </SettingsAction>
                      <SettingsUtility onClick={() => setDeleteId(null)}>
                        Cancel
                      </SettingsUtility>
                    </>
                  ) : (
                    <>
                      <SettingsIconAction
                        title={`Edit ${prompt.title}`}
                        disabled={Boolean(draft)}
                        onClick={() => {
                          setDeleteId(null);
                          setDraft({ ...prompt });
                        }}
                      >
                        <PencilIcon />
                      </SettingsIconAction>
                      <SettingsIconAction
                        title={`Delete ${prompt.title}`}
                        disabled={Boolean(draft)}
                        className="hover:text-destructive"
                        onClick={() => setDeleteId(prompt.id)}
                      >
                        <Trash2Icon />
                      </SettingsIconAction>
                    </>
                  ))
                }
              />
            </div>
          );
        })}
        {prompts.length === 0 && !draft && (
          <SettingsEmptyState>No saved prompts.</SettingsEmptyState>
        )}
        {PROMPT_CUSTOMIZATION_ENABLED && draft && (
          <form
            className="space-y-2 py-3"
            aria-label="Edit library prompt"
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft.title.trim() || !draft.prompt.trim()) return;
              save(draft);
              setDraft(null);
            }}
          >
            <div className="flex items-center gap-2">
              <Popover
                open={iconPickerOpen}
                onOpenChange={(open) => {
                  setIconPickerOpen(open);
                  setIconSearch("");
                  setBrowseIcons(false);
                  setIconPage(0);
                  setCatalogFailed(false);
                }}
              >
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={`Prompt icon: ${draft.icon === undefined ? "Default icon" : selectedIcon ? promptIconLabel(selectedIcon) : "No icon"}`}
                  >
                    {DraftIcon ? (
                      <DraftIcon aria-hidden="true" className="size-4" />
                    ) : (
                      <ImageIcon
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-64 space-y-2 p-2">
                  <SettingsInput
                    className="w-full"
                    aria-label="Search icons"
                    placeholder="Search icons…"
                    value={iconSearch}
                    onChange={(event) => {
                      setIconSearch(event.target.value);
                      setIconPage(0);
                    }}
                  />
                  <div className="grid grid-cols-2 gap-1">
                    <Button
                      type="button"
                      variant={draft.icon === undefined ? "secondary" : "ghost"}
                      size="sm"
                      aria-pressed={draft.icon === undefined}
                      onClick={() => {
                        setDraft({ ...draft, icon: undefined });
                        setIconPickerOpen(false);
                      }}
                    >
                      {DefaultIcon && (
                        <DefaultIcon aria-hidden="true" className="size-4" />
                      )}
                      Default icon
                    </Button>
                    <Button
                      type="button"
                      variant={draft.icon === null ? "secondary" : "ghost"}
                      size="sm"
                      aria-pressed={draft.icon === null}
                      onClick={() => {
                        setDraft({ ...draft, icon: null });
                        setIconPickerOpen(false);
                      }}
                    >
                      <BanIcon aria-hidden="true" className="size-4" /> No icon
                    </Button>
                  </div>
                  <ButtonGroup
                    aria-label="Icon catalog"
                    className="flex items-center gap-1"
                  >
                    {(["Suggested", "All icons"] as const).map((label) => {
                      const all = label === "All icons";
                      const selected = all === showCatalog;
                      return (
                        <Button
                          key={label}
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-pressed={selected}
                          className={cn(
                            "flex-1",
                            selected
                              ? "bg-background text-foreground shadow-sm"
                              : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
                          )}
                          onClick={() => {
                            setBrowseIcons(all);
                            setIconPage(0);
                            if (!all) setIconSearch("");
                          }}
                        >
                          {label}
                        </Button>
                      );
                    })}
                  </ButtonGroup>
                  <div className="grid grid-cols-6 gap-1">
                    {visibleIcons.map((name) => {
                      const label = promptIconLabel(name);
                      const Icon = promptIcon(name);
                      const picked = draft.icon === name;
                      return (
                        <Hint key={name} content={label}>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant={picked ? "secondary" : "ghost"}
                            aria-label={label}
                            aria-pressed={picked}
                            onClick={() => {
                              setDraft({ ...draft, icon: name });
                              setIconPickerOpen(false);
                            }}
                          >
                            <Icon aria-hidden="true" className="size-4" />
                          </Button>
                        </Hint>
                      );
                    })}
                  </div>
                  {showCatalog && matchingIcons.length === 0 && (
                    <p className="px-1 py-2 text-muted-foreground text-xs">
                      {catalogFailed
                        ? "Couldn’t load icons."
                        : iconCatalog
                          ? "No matching icons."
                          : "Loading icons…"}
                    </p>
                  )}
                  {pageCount > 1 && (
                    <div className="flex items-center justify-between text-muted-foreground text-xs">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={iconPage === 0}
                        onClick={() => setIconPage(iconPage - 1)}
                      >
                        Previous
                      </Button>
                      <span aria-live="polite">
                        {iconPage + 1} / {pageCount}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={iconPage + 1 === pageCount}
                        onClick={() => setIconPage(iconPage + 1)}
                      >
                        Next
                      </Button>
                    </div>
                  )}
                </PopoverContent>
              </Popover>
              <SettingsInput
                className="w-full"
                autoFocus
                aria-label="Prompt title"
                placeholder="Prompt title"
                value={draft.title}
                onChange={(event) =>
                  setDraft({ ...draft, title: event.target.value })
                }
              />
            </div>
            <Textarea
              aria-label="Prompt text"
              placeholder="What should the agent do?"
              className="min-h-28 text-sm"
              value={draft.prompt}
              onChange={(event) =>
                setDraft({ ...draft, prompt: event.target.value })
              }
            />
            <SettingsRow title="Available when">
              <SettingsDropdown
                ariaLabel="Prompt availability"
                value={draft.availability}
                options={PROMPT_AVAILABILITY_OPTIONS}
                onChange={(availability) =>
                  setDraft({ ...draft, availability })
                }
              />
            </SettingsRow>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDraft(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!draft.title.trim() || !draft.prompt.trim()}
              >
                Save prompt
              </Button>
            </div>
          </form>
        )}
      </SettingsGroup>
    </div>
  );
}
