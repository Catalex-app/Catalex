import { CHAT_DRAWER_MAX_WIDTH as DRAWER_MAX_WIDTH } from "@/lib/chat-layout";
import {
  type ReactNode,
  useRef,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
} from "react";

import { cn } from "@/lib/utils";
import { isNewChatTab, useAgentChatStore } from "@/stores/agent-chat-store";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Hint } from "@/components/ui/tooltip";
import {
  AgentDraftNotice,
  useActiveAgentQuestion,
} from "./agent-question-prompt";
import { ChatMessages } from "./chat-messages";
import { ChatComposer } from "./chat-composer";
import { ChatTabBar } from "./chat-tab-bar";
import { SessionSelector } from "./session-selector";

const MIN_OPEN_HEIGHT = 150;
const DEFAULT_HEIGHT = 360;
const DRAWER_HEIGHT_RATIO = 0.6;
const COLLAPSE_OPEN_TRANSITION_MS = 160;
const OPEN_DRAG_THRESHOLD = 22;
const COLLAPSE_SNAP_DISTANCE = 16;
const MESSAGE_FADE_DISTANCE = 64;
const MORPH_TRANSITION_MS = 220;
const DRAWER_INTRO_REVEAL_MS = 240;
const DISPLAY_CONTROL_EXTRA_HEIGHT = 24;
const HANDLE_HOVER_SHOW_MS = 50;
const HANDLE_HOVER_HIDE_MS = 150;
const DRAWER_CORNER_RADIUS = 16;
// A docked chat is a workspace card. Rows use the 8px inset of panel headers.
// The input has no box of its own: like a comment card in edit mode, its area
// runs edge to edge and is told apart by a fill alone. The card's outline is
// an inset shadow under the content with 1px of padding in its place, so the
// fill can cover it: around the input the fill itself is the card's edge.
// The prompt box keeps the drawer's own styling.
const DOCKED_CARD_CLASS_NAME = [
  "border-0! p-px shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--border)_70%,transparent)]",
  "[&_[data-mini-chat-bar]]:p-2",
  "[&_[data-chat-tab-row]]:px-2 [&_[data-chat-tab-row]]:pt-1 [&_[data-chat-tab-row]]:pb-1 [&_[data-chat-tab-row]]:before:inset-x-2",
  "[&_[data-review-message]]:px-2 [&_[data-chat-messages-footer]]:px-2",
  "[&_[data-chat-composer-frame]]:p-0",
  "[&_[data-chat-composer-surface]]:rounded-none [&_[data-chat-composer-surface]]:border-0 [&_[data-chat-composer-surface]]:bg-muted/55!",
  // Reach over the card's outline while keeping the content where it was.
  "[&_[data-chat-composer-surface]]:-mx-px [&_[data-chat-composer-surface]]:-mb-px [&_[data-chat-composer-surface]]:w-[calc(100%+2px)] [&_[data-chat-composer-surface]]:px-px [&_[data-chat-composer-surface]]:pb-px",
  "[&_[data-chat-composer-mini]]:py-1.5",
  "[&_[data-prompt-shelf]]:mx-2 [&_[data-prompt-shelf=expanded]]:mt-2",
].join(" ");

export type ChatDisplayMode = "mini" | "half" | "full";

export function ChatDisplayControl({
  mode,
  onChange,
  modes = ["mini", "half", "full"],
  disabled,
}: {
  mode: ChatDisplayMode;
  onChange: (mode: ChatDisplayMode) => void;
  modes?: readonly ChatDisplayMode[];
  disabled?: boolean;
}) {
  return (
    <ButtonGroup
      aria-label="Chat display"
      className="flex w-max items-center gap-1"
    >
      {modes.map((option) => {
        const selected = mode === option;
        return (
          <Button
            key={option}
            type="button"
            variant="ghost"
            size="xs"
            aria-pressed={selected}
            data-chat-display={
              { mini: "Collapsed", half: "Expanded", full: "Workspace" }[option]
            }
            disabled={disabled}
            className={cn(
              selected
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
            )}
            onMouseDown={(event) => {
              // Keep the draft focused; the caller restores it after the switch.
              if (
                event.button === 0 &&
                document.activeElement?.matches(
                  "textarea[data-chat-composer-input]",
                )
              )
                event.preventDefault();
            }}
            onClick={() => onChange(option)}
          >
            <ChatDisplayIcon mode={option} />
            {{ mini: "Mini", half: "Half", full: "Full" }[option]}
          </Button>
        );
      })}
    </ButtonGroup>
  );
}

function ChatDisplayIcon({ mode }: { mode: ChatDisplayMode }) {
  const fillTop = mode === "mini" ? 16 : mode === "half" ? 11 : 5.5;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <rect
        x="5.5"
        y={fillTop}
        width="13"
        height={18.5 - fillTop}
        rx="1"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

interface DrawerPresentation {
  open: boolean;
  showMessages: boolean;
  sessionsInHeader: boolean;
}

export interface ChatDrawerController {
  header: (presentation: DrawerPresentation) => ReactNode;
  composer: (presentation: DrawerPresentation) => ReactNode;
  messages: ReactNode;
  notice?: ReactNode;
  headerLeading?: ReactNode;
  headerTrailing?: ReactNode;
  contentKey?: string;
  maxHeightRatio?: number;
  collapseRequestNonce?: number;
  openRequested?: boolean;
  openForContext?: boolean;
  onOpenRequestHandled?: () => void;
}

interface AgentChatDrawerProps {
  /** Workflow-only presentation; never exposed in the manual mode switch. */
  nano?: boolean;
  /** Lays the chat out as the bottom card of a column instead of floating over it. */
  docked?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  preferredHeight?: number;
  onHeightChange?: (height: number) => void;
  availableHeight?: number;
  displayControl?: ReactNode;
  isExiting?: boolean;
  transitionMorphActive?: boolean;
  morphToPanel?: boolean;
  composerTransferPhase?:
    | "idle"
    | "drawer_exit"
    | "drawer_enter_prep"
    | "drawer_enter";
  introRevealActive?: boolean;
  controller?: ChatDrawerController;
  onOccupiedHeightChange?: (height: number) => void;
}

/** Both roles share drawer geometry and interaction; only author binds author state. */
export function AgentChatDrawer(props: AgentChatDrawerProps) {
  return props.controller ? (
    <ChatDrawerSurface {...props} controller={props.controller} />
  ) : (
    <AuthorChatDrawer {...props} />
  );
}

function AuthorChatDrawer(props: AgentChatDrawerProps) {
  const { resume } = useActiveAgentQuestion();
  const collapseRequestNonce = useAgentChatStore(
    (s) => s.drawerCollapseRequestNonce,
  );
  const openRequested = useAgentChatStore((s) => s.drawerOpenRequested);
  const activeTabId = useAgentChatStore((s) => s.activeTabId);
  const hasNewChat = useAgentChatStore((s) => s.tabs.some(isNewChatTab));
  const requestNewChat = useAgentChatStore((s) => s.requestNewChat);
  const pendingAttachments = useAgentChatStore((s) => s.pendingAttachments);
  return (
    <ChatDrawerSurface
      {...props}
      controller={{
        maxHeightRatio: resume ? 0.85 : DRAWER_HEIGHT_RATIO,
        collapseRequestNonce,
        openRequested,
        onOpenRequestHandled: () =>
          useAgentChatStore.getState().consumeDrawerOpenRequest(),
        openForContext: pendingAttachments.some(
          (context) => !context.selectionKey?.startsWith("file:"),
        ),
        contentKey: activeTabId,
        header: ({ open, sessionsInHeader }) => (
          <ChatTabBar
            compact={props.transitionMorphActive ? false : !open}
            showSessionSelector={!sessionsInHeader}
            showNewChatButton={!sessionsInHeader}
            insetDivider
          />
        ),
        headerLeading: <SessionSelector />,
        headerTrailing: (
          <Hint content="New chat">
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-7 text-muted-foreground disabled:hover:bg-transparent disabled:hover:text-muted-foreground dark:disabled:hover:bg-transparent"
              aria-label="New tab"
              disabled={hasNewChat}
              onClick={() => requestNewChat()}
            >
              <PlusIcon className="size-3.5" />
            </Button>
          </Hint>
        ),
        messages: (
          <ChatMessages
            reservePromptSpace
            revealHistory={props.composerTransferPhase !== "drawer_enter_prep"}
          />
        ),
        notice: <AgentDraftNotice />,
        composer: ({ showMessages }) => <ChatComposer isOpen={showMessages} />,
      }}
    />
  );
}

function ChatDrawerSurface({
  nano = false,
  docked = false,
  open,
  onOpenChange,
  preferredHeight,
  onHeightChange,
  availableHeight,
  displayControl,
  isExiting = false,
  transitionMorphActive = false,
  morphToPanel = false,
  composerTransferPhase = "idle",
  introRevealActive = false,
  controller,
  onOccupiedHeightChange,
}: AgentChatDrawerProps & { controller: ChatDrawerController }) {
  const heightRatio = controller.maxHeightRatio ?? DRAWER_HEIGHT_RATIO;
  const drawerCollapseRequestNonce = controller.collapseRequestNonce ?? 0;
  const drawerOpenRequested = controller.openRequested;

  const [localIsOpen, setLocalIsOpen] = useState(false);
  const isOpen = !nano && (open ?? localIsOpen);
  const setIsOpen = onOpenChange ?? setLocalIsOpen;
  const [localPreferredHeight, setLocalPreferredHeight] =
    useState(DEFAULT_HEIGHT);
  const chosenHeight = preferredHeight ?? localPreferredHeight;
  const [parentHeight, setParentHeight] = useState<number>();
  const [panelTransitionMs, setPanelTransitionMs] = useState(300);
  const [isDragging, setIsDragging] = useState(false);
  const [isCollapsePreview, setIsCollapsePreview] = useState(false);
  const [isHandleHovered, setIsHandleHovered] = useState(false);
  const [isHandleFocused, setIsHandleFocused] = useState(false);
  const handleHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const clearHandleHoverTimer = useCallback(() => {
    if (handleHoverTimerRef.current !== null) {
      clearTimeout(handleHoverTimerRef.current);
      handleHoverTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearHandleHoverTimer, [clearHandleHoverTimer]);
  // Docked has no size switch: its handle is dragged or clicked directly, and
  // morphs into a Mini label while releasing the drag would collapse the chat.
  const showDisplayControl =
    !nano &&
    !docked &&
    Boolean(displayControl) &&
    !transitionMorphActive &&
    (isOpen || isHandleHovered || isHandleFocused || isDragging);
  const snapToMini = docked && isDragging && isCollapsePreview;
  const displayControlExtraHeight =
    showDisplayControl && !docked ? DISPLAY_CONTROL_EXTRA_HEIGHT : 0;
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!onOccupiedHeightChange || !panelRef.current) return;
    const measure = () =>
      onOccupiedHeightChange(
        Math.ceil(panelRef.current!.getBoundingClientRect().height) + 32,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panelRef.current);
    return () => observer.disconnect();
  }, [onOccupiedHeightChange]);
  const handledCollapseRequestRef = useRef(drawerCollapseRequestNonce);
  const hasDraggedRef = useRef(false);
  const dragActiveRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const hostHeight = availableHeight ?? parentHeight;
  const maxOpenHeight =
    hostHeight === undefined ? 400 : hostHeight * heightRatio;
  const minOpenHeight = Math.min(MIN_OPEN_HEIGHT, maxOpenHeight);
  const restingHeight = Math.min(
    Math.max(chosenHeight, minOpenHeight),
    maxOpenHeight,
  );

  // Auto-open only when a new attachment is added.
  useEffect(() => {
    const shouldOpen = controller.openForContext;
    if (shouldOpen && !isOpen) {
      setIsOpen(true);
    }
  }, [isOpen, controller.openForContext, setIsOpen]);

  useLayoutEffect(() => {
    if (availableHeight !== undefined) return;
    const parent = containerRef.current?.parentElement;
    if (!parent) return;
    const measure = () => setParentHeight(parent.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [availableHeight]);

  const setTransitionFor = useCallback(() => {
    setPanelTransitionMs(COLLAPSE_OPEN_TRANSITION_MS);
  }, []);

  useEffect(() => {
    if (drawerCollapseRequestNonce === handledCollapseRequestRef.current)
      return;
    handledCollapseRequestRef.current = drawerCollapseRequestNonce;
    if (!isOpen) return;
    setTransitionFor();
    setIsOpen(false);
  }, [drawerCollapseRequestNonce, isOpen, setTransitionFor]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (transitionMorphActive) return;
      e.preventDefault();
      dragCleanupRef.current?.();
      dragActiveRef.current = true;
      hasDraggedRef.current = false;
      setIsCollapsePreview(false);

      const wasOpenAtDragStart = isOpen;
      const startY = e.clientY;
      const visibleHeight =
        (panelRef.current?.offsetHeight ??
          restingHeight + displayControlExtraHeight) -
        displayControlExtraHeight;
      // Start from the current autofit height without counting the mode switcher.
      const startHeight = wasOpenAtDragStart
        ? Math.min(maxOpenHeight, Math.max(restingHeight, visibleHeight))
        : visibleHeight;
      const historyHeight = messagesRef.current?.offsetHeight;
      // The composer and header stay visible as the history runs out of room.
      const dragMinHeight =
        historyHeight !== undefined
          ? Math.min(
              maxOpenHeight,
              Math.max(minOpenHeight, visibleHeight - historyHeight),
            )
          : minOpenHeight;
      const dragExtraHeight =
        displayControl && !docked ? DISPLAY_CONTROL_EXTRA_HEIGHT : 0;
      let openedFromCollapsedDrag = false;
      let collapseOnRelease = false;

      const handleMouseMove = (event: MouseEvent) => {
        // A release outside the window may never deliver mouseup here.
        if ((event.buttons & 1) === 0) {
          handleMouseUp();
          return;
        }
        const delta = startY - event.clientY;
        if (!wasOpenAtDragStart && !openedFromCollapsedDrag) {
          if (delta <= OPEN_DRAG_THRESHOLD) return;
          openedFromCollapsedDrag = true;
          setPanelTransitionMs(COLLAPSE_OPEN_TRANSITION_MS);
          setIsOpen(true);
        }
        if (!hasDraggedRef.current) {
          if (Math.abs(delta) < 3) return;
          setIsDragging(true);
          hasDraggedRef.current = true;
        }

        collapseOnRelease =
          wasOpenAtDragStart &&
          delta < 0 &&
          startHeight + delta <= dragMinHeight + COLLAPSE_SNAP_DISTANCE;
        setIsCollapsePreview(collapseOnRelease);
        const newHeight = Math.min(
          Math.max(startHeight + delta, dragMinHeight),
          maxOpenHeight,
        );
        if (panelRef.current) {
          panelRef.current.style.setProperty(
            "--drawer-drag-height",
            `${newHeight + dragExtraHeight}px`,
          );
          panelRef.current.style.setProperty(
            "--drawer-message-opacity",
            String(
              Math.min(1, (newHeight - dragMinHeight) / MESSAGE_FADE_DISTANCE),
            ),
          );
        }
      };

      const handleMouseUp = () => {
        if (!dragActiveRef.current) return;
        const panel = panelRef.current;
        const nextHeight = panel
          ? Number.parseFloat(getComputedStyle(panel).height) - dragExtraHeight
          : startHeight;
        dragActiveRef.current = false;
        setIsDragging(false);
        setIsCollapsePreview(false);

        if (collapseOnRelease) {
          setPanelTransitionMs(COLLAPSE_OPEN_TRANSITION_MS);
          setIsOpen(false);
        } else if (
          hasDraggedRef.current &&
          (wasOpenAtDragStart || openedFromCollapsedDrag) &&
          // A drag blocked by the minimum leaves the resting height intact.
          (!wasOpenAtDragStart || Math.abs(nextHeight - startHeight) >= 1)
        ) {
          setLocalPreferredHeight(nextHeight);
          onHeightChange?.(nextHeight);
        }

        dragCleanupRef.current?.();
      };

      dragCleanupRef.current = () => {
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", handleMouseUp);
        window.removeEventListener("blur", handleMouseUp);
        panelRef.current?.style.removeProperty("--drawer-drag-height");
        panelRef.current?.style.removeProperty("--drawer-message-opacity");
        dragActiveRef.current = false;
        dragCleanupRef.current = null;
      };
      window.addEventListener("blur", handleMouseUp);
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [
      restingHeight,
      maxOpenHeight,
      minOpenHeight,
      displayControlExtraHeight,
      isOpen,
      transitionMorphActive,
      onHeightChange,
      displayControl,
      docked,
    ],
  );

  const panelStyle = (): React.CSSProperties => {
    if (transitionMorphActive) {
      return {
        height: "100%",
        maxWidth: "100%",
        borderRadius: "inherit",
      };
    }
    if (!isOpen) {
      // Let flex layout shrink the options, not a measured height feeding back
      // into itself whenever the composer is constrained.
      return docked
        ? { maxHeight: maxOpenHeight + displayControlExtraHeight }
        : {
            maxHeight: `calc(${heightRatio * 100}% + ${displayControlExtraHeight}px)`,
            maxWidth: DRAWER_MAX_WIDTH,
            borderRadius: DRAWER_CORNER_RADIUS,
          };
    }
    const requestedHeight = isDragging
      ? "var(--drawer-drag-height)"
      : `${restingHeight + displayControlExtraHeight}px`;
    return {
      height: `calc-size(auto, min(max(size, ${requestedHeight}), ${maxOpenHeight + displayControlExtraHeight}px))`,
      ...(docked
        ? {}
        : { maxWidth: DRAWER_MAX_WIDTH, borderRadius: DRAWER_CORNER_RADIUS }),
    };
  };

  const setDrawerOpen = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen === isOpen) return;
      setTransitionFor();
      setIsOpen(nextOpen);
    },
    [isOpen, setIsOpen, setTransitionFor],
  );

  const handleHeaderBarClick = useCallback(() => {
    if (transitionMorphActive) return;
    setDrawerOpen(!isOpen);
  }, [isOpen, setDrawerOpen, transitionMorphActive]);

  useEffect(() => {
    if (!drawerOpenRequested) return;
    setDrawerOpen(true);
    controller.onOpenRequestHandled?.();
  }, [drawerOpenRequested, setDrawerOpen, controller.onOpenRequestHandled]);

  const showFullChatContent = !nano && (isOpen || transitionMorphActive);
  const sessionsInHeader = isOpen && !transitionMorphActive && !docked;
  const presentation = {
    open: isOpen,
    showMessages: showFullChatContent,
    sessionsInHeader,
  };
  const isComposerTransferActive = composerTransferPhase !== "idle";
  const chromeTransition = transitionMorphActive
    ? morphToPanel
      ? "opacity 80ms cubic-bezier(0.2, 0.9, 0.25, 1), transform 120ms cubic-bezier(0.2, 0.9, 0.25, 1), max-height 120ms cubic-bezier(0.2, 0.9, 0.25, 1)"
      : "opacity 110ms cubic-bezier(0.2, 0.9, 0.25, 1) 40ms, transform 150ms cubic-bezier(0.2, 0.9, 0.25, 1) 20ms, max-height 140ms cubic-bezier(0.2, 0.9, 0.25, 1) 20ms"
    : undefined;

  useEffect(() => {
    if (!transitionMorphActive) return;
    clearHandleHoverTimer();
    setIsHandleHovered(false);
  }, [transitionMorphActive, clearHandleHoverTimer]);

  const handle = (
    <div
      className={cn(
        "mx-auto flex w-64 max-w-full items-center justify-center",
        docked
          ? // Fills the 16px gap above the chat card.
            "pointer-events-auto absolute inset-x-0 -top-4 z-20 h-4"
          : "relative transition-[height] ease-out",
        sessionsInHeader &&
          "col-start-2 w-auto @max-[280px]/chat-drawer:[&_[data-chat-display]_svg]:hidden",
      )}
      style={
        docked
          ? undefined
          : {
              height: 16 + displayControlExtraHeight,
              transitionDuration: `${panelTransitionMs}ms`,
            }
      }
      onMouseEnter={() => {
        clearHandleHoverTimer();
        handleHoverTimerRef.current = setTimeout(() => {
          handleHoverTimerRef.current = null;
          setPanelTransitionMs(COLLAPSE_OPEN_TRANSITION_MS);
          setIsHandleHovered(true);
        }, HANDLE_HOVER_SHOW_MS);
      }}
      onMouseLeave={() => {
        clearHandleHoverTimer();
        handleHoverTimerRef.current = setTimeout(() => {
          handleHoverTimerRef.current = null;
          setIsHandleHovered(false);
        }, HANDLE_HOVER_HIDE_MS);
      }}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) setIsHandleFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setIsHandleFocused(false);
      }}
      onMouseDownCapture={(event) => {
        if (event.button === 0) hasDraggedRef.current = false;
        if (
          (event.target as HTMLElement).closest(
            '[data-chat-display="Expanded"]',
          )
        ) {
          handleMouseDown(event);
        }
      }}
      onClickCapture={(event) => {
        if (!hasDraggedRef.current) return;
        hasDraggedRef.current = false;
        if (event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <button
        type="button"
        aria-label="Toggle drawer"
        onMouseDown={handleMouseDown}
        onClick={handleHeaderBarClick}
        disabled={transitionMorphActive}
        tabIndex={showDisplayControl ? -1 : 0}
        className={cn(
          "absolute inset-0 flex items-center justify-center",
          docked && "cursor-row-resize",
          showDisplayControl && "pointer-events-none",
        )}
      >
        {docked ? (
          // The handle itself grows into the outline of the Mini label.
          <span
            data-drag-snap-target={snapToMini ? "mini" : undefined}
            className={cn(
              // One inset stroke at every size: it fills the 3px pill and
              // thins to half that width as the label's outline, so nothing
              // swaps mid-morph. The pill's stroke overlaps itself so it stays
              // solid on 1x displays. The radius stays a real length; "full"
              // would not interpolate.
              "flex shrink-0 items-center justify-center overflow-hidden bg-background text-foreground ring-muted-foreground/30 ring-inset transition-[width,height,border-radius,box-shadow] duration-200 ease-out motion-reduce:transition-none",
              snapToMini
                ? "h-7 w-[68px] rounded-lg ring-[1.5px]"
                : "h-[3px] w-10 rounded-[1.5px] ring-2",
            )}
          >
            <span
              aria-hidden={!snapToMini}
              className={cn(
                "flex items-center gap-1 whitespace-nowrap font-medium text-xs transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none [&_svg]:size-3",
                snapToMini
                  ? "scale-100 opacity-100 delay-75"
                  : "scale-50 opacity-0",
              )}
            >
              <ChatDisplayIcon mode="mini" />
              Mini
            </span>
          </span>
        ) : (
          <span
            className="h-[3px] w-10 rounded-full bg-muted-foreground/30 transition-opacity duration-150 motion-reduce:transition-none"
            style={{
              opacity: showDisplayControl ? 0 : 1,
            }}
          />
        )}
      </button>
      {!docked && (
        <div
          inert={!showDisplayControl}
          data-drag-snap-target={
            isDragging && isCollapsePreview ? "mini" : undefined
          }
          className={cn(
            "relative transition-opacity duration-150 motion-reduce:transition-none",
            showDisplayControl
              ? "opacity-100"
              : "pointer-events-none opacity-0",
            "[&_[data-chat-display=Expanded]]:cursor-row-resize",
            isDragging &&
              isCollapsePreview &&
              "[&_[data-chat-display=Collapsed]]:bg-primary/5 [&_[data-chat-display=Collapsed]]:text-primary [&_[data-chat-display=Collapsed]]:ring-1 [&_[data-chat-display=Collapsed]]:ring-primary/40 [&_[data-chat-display=Collapsed]]:ring-inset dark:[&_[data-chat-display=Collapsed]]:bg-primary/10",
          )}
        >
          {displayControl}
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={containerRef}
      className={cn(
        "pointer-events-none flex items-end justify-center transition-[padding] duration-300 ease-out",
        // Docked, the margin widens the card gap to 16px for the handle.
        docked ? "relative mt-2 shrink-0" : "absolute inset-0 z-10",
        transitionMorphActive
          ? "items-stretch justify-stretch p-0"
          : !docked && "p-4",
      )}
      style={{
        transitionDuration: `${transitionMorphActive || isComposerTransferActive ? MORPH_TRANSITION_MS : panelTransitionMs}ms`,
      }}
    >
      {/* Chat panel */}
      <div
        ref={panelRef}
        data-chat-drawer-panel="true"
        data-chat-drawer-mode={nano ? "nano" : isOpen ? "half" : "mini"}
        className={cn(
          "flex w-full flex-col overflow-hidden border bg-background transition-[height,max-width,border-radius,border-color,box-shadow,opacity,transform] duration-300 ease-out",
          transitionMorphActive ? "pointer-events-none" : "pointer-events-auto",
          transitionMorphActive
            ? "border-border/70 bg-card shadow-none"
            : docked
              ? cn("rounded-panel border-border/70", DOCKED_CARD_CLASS_NAME)
              : "border-border shadow-2xl",
          "scale-100 opacity-100",
          isDragging && "!transition-none",
        )}
        style={{
          ...panelStyle(),
          // Keep collapsed sizing intrinsic while animating to/from an open height.
          interpolateSize: "allow-keywords",
          transitionDuration: `${transitionMorphActive || isComposerTransferActive ? 0 : panelTransitionMs}ms`,
          transformOrigin: "50% 50%",
          animation: isExiting
            ? "workspace-drawer-tv-off 220ms both cubic-bezier(0.55, 0.06, 0.68, 0.19)"
            : introRevealActive
              ? `drawer-opacity-reveal ${DRAWER_INTRO_REVEAL_MS}ms both cubic-bezier(0.2, 0.9, 0.25, 1)`
              : undefined,
        }}
      >
        {/* Header with drag handle, tab bar, and session selector */}
        {!nano && (
          <div
            className="@container/chat-drawer shrink-0 transition-[opacity,transform,max-height] duration-200 ease-out"
            style={{
              opacity: transitionMorphActive ? (morphToPanel ? 0 : 1) : 1,
              transform:
                transitionMorphActive && morphToPanel
                  ? "translate3d(0, -8px, 0)"
                  : "translate3d(0, 0, 0)",
              maxHeight: transitionMorphActive && morphToPanel ? 0 : 160,
              transition: chromeTransition,
              pointerEvents: transitionMorphActive ? "none" : undefined,
            }}
          >
            <div
              className={cn(
                "relative",
                sessionsInHeader &&
                  "grid grid-cols-[minmax(2.75rem,1fr)_auto_minmax(2.75rem,1fr)]",
              )}
            >
              {!docked && handle}
              {sessionsInHeader && (
                <>
                  <div className="absolute inset-y-0 left-2 flex items-center">
                    {controller.headerLeading}
                  </div>
                  <div className="absolute inset-y-0 right-2 flex items-center">
                    {controller.headerTrailing}
                  </div>
                </>
              )}
            </div>
            {controller.header(presentation)}
          </div>
        )}

        {/* History fills the remaining space without increasing the autofit height. */}
        {showFullChatContent && (
          <div
            key={controller.contentKey}
            ref={messagesRef}
            data-chat-messages
            className="chat-conversation-fade relative min-h-0 flex-1 overflow-hidden [contain:size]"
            style={{ opacity: "var(--drawer-message-opacity, 1)" }}
          >
            {controller.messages}
          </div>
        )}

        {showFullChatContent && controller.notice}

        {/* Composer */}
        <div
          data-chat-composer-shell="true"
          data-composer-transfer-phase={composerTransferPhase}
          className="mt-auto flex min-h-0 flex-col"
          style={{
            opacity: composerTransferPhase === "drawer_enter_prep" ? 0 : 1,
            transform:
              composerTransferPhase === "drawer_exit"
                ? "translate3d(0, calc(105% + 56px), 0) scaleX(0.9) scaleY(1.14)"
                : composerTransferPhase === "drawer_enter_prep"
                  ? "translate3d(0, calc(105% + 56px), 0)"
                  : "translate3d(0, 0, 0)",
            transformOrigin: "50% 100%",
            transition:
              composerTransferPhase === "drawer_exit"
                ? "none"
                : composerTransferPhase === "drawer_enter"
                  ? "transform 210ms cubic-bezier(0.18, 1.15, 0.24, 1), opacity 170ms cubic-bezier(0.18, 0.9, 0.24, 1)"
                  : "none",
            animation:
              composerTransferPhase === "drawer_exit"
                ? "composer-rush-exit-drawer 190ms both linear"
                : "none",
            pointerEvents:
              composerTransferPhase === "drawer_exit" ||
              composerTransferPhase === "drawer_enter_prep"
                ? "none"
                : undefined,
          }}
        >
          {controller.composer(presentation)}
        </div>
      </div>
      {docked && !nano && handle}
    </div>
  );
}
