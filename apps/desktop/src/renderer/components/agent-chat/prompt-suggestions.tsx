import { usePromptLibrary } from "@/stores/prompt-library-store";
import { useLibraryPromptsExpanded } from "@/hooks/use-library-prompts-expanded";
import { useChatSendUnavailable } from "@/hooks/use-chat-send-unavailable";
import { ButtonGroup } from "@/components/ui/button-group";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Hint } from "@/components/ui/tooltip";
import { invoke } from "@/lib/desktop/core";
import {
  confirmUnavailableContextSnapshots,
  isSameSelectionContext,
  pinnedContextsEqual,
  removeSentContexts,
  type ChatContextBadge,
} from "@/lib/chat-context";
import { clearAuthorLiveWorkspaceContexts } from "@/lib/selection-chat";
import {
  resolveLibraryPromptContext,
  visiblePromptLibrary,
  type LibraryPrompt,
} from "@/lib/prompt-library";
import { libraryPromptIcon } from "@/lib/prompt-icons";
import { cn } from "@/lib/utils";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import { useSettingsStore } from "@/stores/settings-store";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronUpIcon,
  MoreHorizontalIcon,
  PinIcon,
} from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { toast } from "sonner";
import "./prompt-suggestions.css";

interface PromptSuggestionsController {
  prompts: LibraryPrompt[];
  folded: boolean;
  pinned: boolean;
  setExpanded: (expanded: boolean) => void;
  setPinned: (pinned: boolean) => void;
  unavailable: (prompt: LibraryPrompt) => string | undefined;
  send: (prompt: LibraryPrompt) => void;
}
export interface ChatPromptLibrary {
  prompts: LibraryPrompt[];
  liveContexts?: ChatContextBadge[];
  prepareContexts?: (contexts: ChatContextBadge[]) => ChatContextBadge[];
  onRemoveLiveContext?: (context: ChatContextBadge) => void;
  onAccepted?: () => void;
  resolvePrompt: (
    prompt: LibraryPrompt,
    contexts: ChatContextBadge[],
  ) => {
    context?: ChatContextBadge;
    contexts?: ChatContextBadge[];
    unavailable?: string;
  };
}
interface PromptSuggestionsProps {
  collapsible?: boolean;
  compact?: boolean;
  menuOnly?: boolean;
  compactExpanded?: boolean;
  onCompactExpandedChange?: (expanded: boolean) => void;
  foldedPlacement?: "half";
  promptLibrary?: ChatPromptLibrary;
}
export function PromptSuggestions(props: PromptSuggestionsProps) {
  return props.promptLibrary ? (
    <SharedPromptSuggestions {...props} promptLibrary={props.promptLibrary} />
  ) : (
    <AuthorPromptSuggestions {...props} />
  );
}
function AuthorPromptSuggestions(props: PromptSuggestionsProps) {
  const library = usePromptLibrary("author");
  // Only issue availability depends on document edits. Resolve whole-file
  // prompts from the live store without capturing saved disk versions.
  const diagnostics = useDocumentStore((state) => {
    const snapshot = state.promptDiagnostics;
    if (!snapshot) return null;
    const file = state.files.find((file) => file.id === state.activeFileId);
    return file?.relativePath === snapshot.filePath &&
      file.content === snapshot.content
      ? snapshot
      : null;
  });
  const draftSessionId = useDocumentStore(
    (state) => state.agentWorkspaceSessionId,
  );
  const projectRoot = useDocumentStore((state) => state.projectRoot);
  return (
    <SharedPromptSuggestions
      {...props}
      promptLibrary={{
        prompts: visiblePromptLibrary(library).filter(
          (prompt) => prompt.enabled,
        ),
        resolvePrompt: (prompt, contexts) => {
          const { files, activeFileId } = useDocumentStore.getState();
          return resolveLibraryPromptContext(
            prompt,
            contexts,
            files.find((file) => file.id === activeFileId),
            draftSessionId,
            diagnostics,
            projectRoot,
          );
        },
      }}
    />
  );
}

/** Send a saved prompt with all attached contexts while keeping typed draft text. */
function SharedPromptSuggestions({
  collapsible,
  compact = false,
  menuOnly = false,
  compactExpanded = true,
  onCompactExpandedChange,
  foldedPlacement,
  promptLibrary,
}: PromptSuggestionsProps & { promptLibrary: ChatPromptLibrary }) {
  const pinned = useSettingsStore((state) => state.keepMiniPromptsOpen);
  const setPinned = useSettingsStore((state) => state.setKeepMiniPromptsOpen);
  const activeTab = useAgentChatStore((state) =>
    state.tabs.find((tab) => tab.id === state.activeTabId),
  );
  const draft = activeTab?.draft;
  const folded = !useLibraryPromptsExpanded(activeTab, pinned);
  const { unavailable: sendUnavailable } = useChatSendUnavailable();
  const setExpanded = (expanded: boolean) => {
    if (compact && onCompactExpandedChange) onCompactExpandedChange(expanded);
    else if (activeTab)
      useAgentChatStore
        .getState()
        .setMiniPromptsExpanded(activeTab.id, expanded);
  };
  const { prompts, resolvePrompt } = promptLibrary;
  const resolve = (prompt: LibraryPrompt) =>
    resolvePrompt(prompt, draft?.pinnedContexts ?? []);
  const unavailable = (prompt: LibraryPrompt) =>
    !draft
      ? "Open a chat first"
      : (sendUnavailable ?? resolve(prompt).unavailable);
  const send = (prompt: LibraryPrompt) => {
    if (unavailable(prompt)) return;
    const draftContexts = draft?.pinnedContexts ?? [];
    const result = resolve(prompt);
    if (result.unavailable) return;
    const resolvedContexts =
      result.contexts ?? (result.context ? [result.context] : []);
    const preparedContexts =
      promptLibrary.prepareContexts?.(resolvedContexts) ?? resolvedContexts;
    if (!confirmUnavailableContextSnapshots(preparedContexts)) return;
    const sentDraftContexts = draftContexts.filter((context) =>
      resolvedContexts.some(
        (sent) => sent === context || isSameSelectionContext(context, sent),
      ),
    );
    const tabId = activeTab?.id;
    void useAgentChatStore
      .getState()
      .sendPrompt(
        prompt.prompt,
        preparedContexts.length ? preparedContexts : undefined,
        false,
        () => {
          if (sentDraftContexts.length > 0) {
            if (promptLibrary.onRemoveLiveContext) {
              for (const live of promptLibrary.liveContexts ?? []) {
                if (
                  sentDraftContexts.some((context) =>
                    isSameSelectionContext(context, live),
                  )
                ) {
                  promptLibrary.onRemoveLiveContext(live);
                }
              }
            } else {
              clearAuthorLiveWorkspaceContexts(sentDraftContexts);
            }
            if (tabId) {
              const chat = useAgentChatStore.getState();
              const currentTab = chat.tabs.find((tab) => tab.id === tabId);
              if (currentTab) {
                const nextContexts = removeSentContexts(
                  currentTab.draft.pinnedContexts,
                  sentDraftContexts,
                );
                if (
                  !pinnedContextsEqual(
                    currentTab.draft.pinnedContexts,
                    nextContexts,
                  )
                ) {
                  chat.saveDraft(tabId, {
                    ...currentTab.draft,
                    pinnedContexts: nextContexts,
                  });
                }
              }
            }
          }
          promptLibrary.onAccepted?.();
        },
      )
      .catch((error) => toast.error(`Could not send prompt: ${String(error)}`));
  };
  return (
    <PromptSuggestionsSurface
      collapsible={collapsible}
      compact={compact}
      menuOnly={menuOnly}
      compactExpanded={compactExpanded}
      foldedPlacement={foldedPlacement}
      controller={{
        prompts,
        folded,
        pinned,
        setExpanded,
        setPinned,
        unavailable,
        send,
      }}
    />
  );
}

function PromptSuggestionsSurface({
  collapsible = true,
  compact = false,
  menuOnly = false,
  compactExpanded = true,
  foldedPlacement,
  controller,
}: PromptSuggestionsProps & { controller: PromptSuggestionsController }) {
  const { prompts, folded, pinned, setExpanded, setPinned, send } = controller;
  const cardsId = useId();
  const resolve = (prompt: LibraryPrompt) => ({
    unavailable: controller.unavailable(prompt),
  });
  const unpinAndFold = () => {
    setExpanded(false);
    setPinned(false);
  };
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = scrollRef.current;
    if (menuOnly || !strip) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || strip.scrollWidth <= strip.clientWidth) return;
      const delta =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX)
          ? event.deltaY
          : event.deltaX;
      if (delta === 0) return;
      event.preventDefault();
      strip.scrollLeft += delta;
    };
    // A non-passive listener prevents the wheel from also scrolling the workspace.
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, [compact, menuOnly]);
  const Surface = compact ? ButtonGroup : "div";
  const manage = () => {
    void invoke("open_settings_window", { section: "agent" }).catch((error) =>
      toast.error(`Could not open Settings: ${String(error)}`),
    );
  };

  const controls = (
    <div
      data-prompt-divider={
        !compact && !menuOnly && !folded ? "left" : undefined
      }
      className={
        compact || menuOnly
          ? "contents"
          : cn(
              "flex shrink-0 flex-col",
              folded ? "w-[21px]" : "w-6 border-border/70 border-l",
            )
      }
    >
      {collapsible && !compact && !menuOnly && (
        <Hint
          content={
            pinned
              ? "Unpin and collapse"
              : folded
                ? "Show prompt cards"
                : "Hide prompt cards"
          }
        >
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn(
              "h-auto min-h-7 w-full flex-1 rounded-none p-0",
              folded && "text-muted-foreground",
            )}
            aria-label={
              pinned
                ? "Unpin and collapse"
                : folded
                  ? "Show prompt cards"
                  : "Hide prompt cards"
            }
            aria-expanded={!folded}
            aria-controls={cardsId}
            onClick={() => (pinned ? unpinAndFold() : setExpanded(folded))}
          >
            {pinned ? (
              <PinIcon className="size-3.5" />
            ) : folded ? (
              <ChevronUpIcon className="size-3.5" />
            ) : (
              <ChevronDownIcon className="size-3.5" />
            )}
          </Button>
        </Hint>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={menuOnly ? "Prompts" : "All prompts"}
            data-prompt-divider={compact ? "left" : undefined}
            className={
              compact
                ? "h-full w-[21px] shrink-0 rounded-none rounded-r-[5px] border-border/70 border-l p-0 has-[>svg]:px-0"
                : menuOnly
                  ? "h-7 text-muted-foreground text-xs"
                  : cn(
                      "h-auto min-h-0 w-full flex-1 rounded-none border-border/70 border-t p-0 has-[>svg]:px-0",
                      folded && "hidden",
                    )
            }
          >
            {menuOnly ? "Prompts" : <MoreHorizontalIcon className="size-3" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="max-w-xs">
          {prompts.map((prompt) => {
            const { unavailable } = resolve(prompt);
            const Icon = libraryPromptIcon(prompt);
            return (
              <DropdownMenuItem
                key={prompt.id}
                disabled={Boolean(unavailable)}
                onSelect={() => send(prompt)}
              >
                <span className="flex max-w-full items-center gap-1.5">
                  {Icon && (
                    <Icon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="truncate">{prompt.title}</span>
                </span>
              </DropdownMenuItem>
            );
          })}
          {prompts.length > 0 && <DropdownMenuSeparator />}
          {collapsible && (
            <DropdownMenuCheckboxItem
              checked={pinned}
              indicatorPosition="end"
              onCheckedChange={(checked) => {
                if (checked) setPinned(true);
                else unpinAndFold();
              }}
            >
              Pin prompt bar
            </DropdownMenuCheckboxItem>
          )}
          <DropdownMenuItem onSelect={manage}>Manage prompts…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <Surface
      variant={compact ? "plain" : undefined}
      aria-label={compact ? "Suggested prompts" : undefined}
      data-prompt-suggestions={
        menuOnly ? "menu" : compact ? "compact" : "cards"
      }
      data-folded-prompt-toggle={folded ? foldedPlacement : undefined}
      className={cn(
        menuOnly
          ? "flex shrink-0"
          : compact
            ? cn(
                "absolute top-0 right-0 flex h-[30px] min-w-0 items-stretch overflow-hidden rounded-md p-0 outline-none transition-[width] duration-200 ease-out motion-reduce:transition-none",
                "border border-border/70 bg-muted/30",
                compactExpanded ? "w-full" : "w-[23px]",
              )
            : cn(
                "ml-auto flex min-h-[30px] min-w-0 shrink-0 items-stretch overflow-hidden border border-border/70 transition-[width,border-radius] duration-200 ease-out motion-reduce:transition-none",
                folded
                  ? "w-[23px] rounded-md bg-background"
                  : "w-full rounded-xl bg-muted/10",
              ),
      )}
    >
      {collapsible && compact && (
        <Hint
          content={
            pinned
              ? "Unpin and collapse"
              : compactExpanded
                ? "Hide prompts"
                : "Show prompts"
          }
        >
          <Button
            variant="ghost"
            size="icon-sm"
            data-prompt-divider={compactExpanded ? "right" : undefined}
            className={cn(
              "h-full w-[21px] shrink-0 rounded-none rounded-l-[5px] p-0",
              compactExpanded
                ? "border-border/70 border-r"
                : "rounded-r-[5px] text-muted-foreground",
            )}
            aria-label={
              pinned
                ? "Unpin and collapse"
                : compactExpanded
                  ? "Hide prompts"
                  : "Show prompts"
            }
            aria-expanded={compactExpanded}
            aria-controls={cardsId}
            onClick={() => {
              if (pinned) {
                unpinAndFold();
              } else setExpanded(!compactExpanded);
            }}
          >
            {pinned ? (
              <PinIcon className="size-3" />
            ) : (
              <ChevronLeftIcon
                className={cn(
                  "size-3.5 transition-transform duration-200 ease-out motion-reduce:transition-none",
                  compactExpanded && "rotate-180",
                )}
              />
            )}
          </Button>
        </Hint>
      )}
      {!menuOnly && (
        <div
          id={cardsId}
          ref={scrollRef}
          data-prompt-scroll=""
          aria-hidden={(compact ? !compactExpanded : folded) || undefined}
          inert={compact ? !compactExpanded : folded}
          className={
            compact
              ? cn(
                  "scrollbar-none flex min-w-0 flex-1 items-stretch overflow-x-auto transition-[opacity,visibility] duration-150 ease-out motion-reduce:transition-none",
                  compactExpanded
                    ? "visible opacity-100"
                    : "invisible opacity-0",
                )
              : cn(
                  "scrollbar-none flex min-w-0 flex-1 items-stretch overflow-x-auto transition-[max-height,opacity,visibility] duration-200 ease-out motion-reduce:transition-none",
                  folded
                    ? "invisible max-h-0 opacity-0"
                    : "visible max-h-28 opacity-100",
                )
          }
        >
          {prompts.map((prompt, index) => {
            const { unavailable } = resolve(prompt);
            const Icon = libraryPromptIcon(prompt);
            const description =
              unavailable ?? prompt.description ?? prompt.prompt;
            return (
              <Hint key={prompt.id} content={description}>
                <Button
                  variant="ghost"
                  size="sm"
                  data-prompt-divider={
                    index < prompts.length - 1 ? "right" : undefined
                  }
                  aria-label={prompt.title}
                  disabled={Boolean(unavailable)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => send(prompt)}
                  className={
                    compact
                      ? "h-full min-w-max flex-1 shrink-0 rounded-none border-border/70 border-r px-3 font-normal text-xs shadow-none last:border-r-0"
                      : "h-auto min-h-18 min-w-44 flex-1 shrink-0 flex-col items-start justify-start gap-1 whitespace-normal rounded-none border-border/70 border-r px-4 py-2 text-left font-normal shadow-none last:border-r-0"
                  }
                >
                  <span className="flex max-w-full items-center gap-1.5">
                    {Icon && (
                      <Icon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    )}
                    <span
                      className={
                        compact
                          ? "whitespace-nowrap"
                          : "line-clamp-2 font-medium text-xs"
                      }
                    >
                      {prompt.title}
                    </span>
                  </span>
                  {!compact && (
                    <span className="line-clamp-2 text-[11px] text-muted-foreground leading-4">
                      {description}
                    </span>
                  )}
                </Button>
              </Hint>
            );
          })}
        </div>
      )}
      {compact && collapsible && (
        <div
          aria-hidden={!compactExpanded}
          inert={!compactExpanded}
          className={cn(
            "flex h-full shrink-0 transition-[opacity,visibility] duration-150 ease-out motion-reduce:transition-none",
            compactExpanded ? "visible opacity-100" : "invisible opacity-0",
          )}
        >
          {controls}
        </div>
      )}
      {!compact && controls}
    </Surface>
  );
}
