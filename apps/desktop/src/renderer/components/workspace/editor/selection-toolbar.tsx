import { canHandleEscape, consumeKey, ownsKey } from "@/lib/keyboard-events";
import { commentColors, type CommentColor } from "@/lib/comment-colors";
import { useSettingsStore } from "@/stores/settings-store";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import {
  SessionStatusIndicator,
  useSessionStatus,
} from "@/components/agent-chat/session-status";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EraserIcon,
  HighlighterIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import type { ChatContextBadge } from "@/lib/chat-context";
import {
  isReferencePanelWindow,
  openChatPanelSnapshot,
  subscribePanelSessions,
} from "@/lib/panel-window-runtime";
import { pinSelectionToChat, selectionChatTargets } from "@/lib/selection-chat";
import { animateEditorPopup } from "./popup-animation";
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type ComponentProps,
} from "react";
import { createPortal } from "react-dom";
import {
  isCommentHighlight,
  type InlineEditorComment,
} from "./inline-comments";

const selectionSurfaceClassName =
  "popup-glass rounded-lg border border-[color:var(--popup-surface-border,var(--border))] bg-[var(--popup-surface-background,var(--background))] text-foreground shadow-[0_0_0_transparent,var(--popup-surface-shadow,var(--shadow-xl))]";
const paletteColors = Object.keys(commentColors) as CommentColor[];

export const SEND_TO_CHAT_LABEL = "Send to chat";

export interface ToolbarAction {
  disabled?: boolean;
  busy?: boolean;
  description?: string;
  id: string;
  isAI: boolean;
  label: string;
  icon: ReactNode;
  confirmation?: { label: string; accessibleLabel: string };
  hint?: string; // e.g. "Double-click also works"
}

interface SelectionToolbarProps {
  position: { top: number; left: number };
  getAnchor?: () => {
    top: number;
    left: number;
    focusTarget?: HTMLElement;
    bottomLimit?: number;
    expandLeft?: boolean;
    bounds?: { top: number; bottom: number; left: number; right: number };
  } | null;
  contextLabel: string;
  selectionContext?: ChatContextBadge | null;
  actions: ToolbarAction[];
  commentColor?: CommentColor;
  commentColorsDisabled?: boolean;
  onCommentColor?: (color: CommentColor) => void;
  onHighlight?: (color: CommentColor) => void;
  aiEnabled?: boolean;
  onAction: (actionId: string) => void;
  onDismiss: (reason?: "outside" | "escape") => void;
}

export function SelectionToolbar({
  position,
  contextLabel: _contextLabel,
  selectionContext,
  getAnchor,
  actions,
  commentColor,
  commentColorsDisabled,
  onCommentColor,
  onHighlight,
  aiEnabled = true,
  onAction,
  onDismiss,
}: SelectionToolbarProps) {
  const lastColor = useSettingsStore((state) => state.lastCommentColor);
  const selectedColor = commentColor ?? lastColor;
  const hasPalette = Boolean(onCommentColor || onHighlight);
  const chooseColor = (color: CommentColor) => {
    if (commentColorsDisabled) return;
    onCommentColor?.(color);
    useSettingsStore.getState().setLastCommentColor(color);
  };
  const visibleActions = actions.filter((action) => aiEnabled || !action.isAI);
  const groupedActions: ToolbarAction[] = [
    ...visibleActions.filter((action) => action.isAI),
    ...(onHighlight
      ? [
          {
            id: "highlight",
            label: "Highlight",
            isAI: false,
            icon: <HighlighterIcon className="size-4" />,
            disabled: commentColorsDisabled,
          },
        ]
      : []),
    ...visibleActions.filter((action) => !action.isAI),
  ];
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [confirmingAction, setConfirmingAction] = useState<string | null>(null);
  const expanded = !getAnchor || hovered || focused || chatMenuOpen;
  const tabs = useAgentChatStore((s) => s.tabs);
  const activeTabId = useAgentChatStore((s) => s.activeTabId);
  const chatProjectRoot = useAgentChatStore((s) => s.chatProjectRoot);
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const openPanels = useSyncExternalStore(
    subscribePanelSessions,
    openChatPanelSnapshot,
  );
  const targets =
    isReferencePanelWindow() && projectRoot && chatProjectRoot === projectRoot
      ? selectionChatTargets(tabs, activeTabId, openPanels)
      : [];
  const getStatus = useSessionStatus();
  const expandedWidth =
    targets.length === 1 && targets[0].location === "Main & Pop-out"
      ? 256
      : 184;
  const chatMenuRef = useRef<HTMLDivElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const focusChatOnOpen = useRef(false);
  const restoreSendFocus = useRef(false);
  const showChatChoices = (keyboard = false) => {
    focusChatOnOpen.current = keyboard;
    setChatMenuOpen(true);
  };
  const returnToActions = useCallback(() => {
    restoreSendFocus.current = Boolean(
      toolbarRef.current?.contains(document.activeElement),
    );
    setChatMenuOpen(false);
  }, []);
  useLayoutEffect(() => {
    if (chatMenuOpen && focusChatOnOpen.current) {
      chatMenuRef.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
        ?.focus();
      focusChatOnOpen.current = false;
    } else if (!chatMenuOpen && restoreSendFocus.current) {
      sendButtonRef.current?.focus();
      restoreSendFocus.current = false;
    }
  }, [chatMenuOpen]);
  useEffect(() => {
    if (targets.length <= 1 && chatMenuOpen) returnToActions();
  }, [targets.length, chatMenuOpen, returnToActions]);
  const hasAnnotationActions = hasPalette || groupedActions.length > 0;
  const hasSendToChat = Boolean(selectionContext && targets.length > 0);
  const hasActions = hasAnnotationActions || hasSendToChat;

  const animationRef = useRef<Animation | null>(null);
  const visibleRef = useRef(false);
  const setVisible = useCallback((visible: boolean) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || visibleRef.current === visible) return;
    visibleRef.current = visible;
    if (visible) toolbar.style.visibility = "visible";
    animationRef.current = animateEditorPopup(
      toolbar,
      visible,
      animationRef.current,
      () => {
        animationRef.current = null;
        if (!visibleRef.current) toolbar.style.visibility = "hidden";
      },
    );
  }, []);

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    toolbar.style.opacity = "0";
    toolbar.style.visibility = "hidden";
    visibleRef.current = false;
    return () => {
      // React removes the toolbar immediately on selection dismissal. Retain an
      // inert visual copy just long enough to complete the same exit motion.
      const style = getComputedStyle(toolbar);
      const opacity = style.opacity;
      const rect = toolbar.getBoundingClientRect();
      const transform = style.transform;
      animationRef.current?.cancel();
      animationRef.current = null;
      if (style.visibility === "hidden" || Number(opacity) === 0) return;
      const exit = toolbar.cloneNode(true) as HTMLElement;
      exit.removeAttribute("data-selection-toolbar");
      exit.setAttribute("data-selection-toolbar-exit", "true");
      exit.setAttribute("aria-hidden", "true");
      Object.assign(exit.style, {
        position: "fixed",
        top: `${rect.top}px`,
        left: `${rect.left}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        opacity,
        transform,
        pointerEvents: "none",
      });
      exit.inert = true;
      document.body.append(exit);
      animateEditorPopup(exit, false, null, () => exit.remove());
    };
  }, [hasActions]);

  // Measure while open so pane resizing and animated drawers cannot cover the
  // toolbar. Like diagnostics, hold it at the available bottom boundary.
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (toolbar && getAnchor) {
      let frame = 0;
      const trackCursor = () => {
        const anchor = getAnchor();

        if (anchor) {
          if (anchor.bounds) {
            const { top, bottom, left, right } = anchor.bounds;
            toolbar.style.maxHeight = `${Math.max(0, bottom - top)}px`;
            toolbar.style.top = `${Math.max(top, Math.min(anchor.top, bottom - toolbar.offsetHeight))}px`;
            if (anchor.expandLeft) {
              const fixedRight = Math.min(
                right,
                Math.max(left + 42, anchor.left + 42),
              );
              toolbar.style.left = "auto";
              toolbar.style.right = `${window.innerWidth - fixedRight}px`;
              toolbar.style.maxWidth = `${Math.max(0, fixedRight - left)}px`;
            } else {
              const available = Math.max(0, right - left);
              toolbar.style.maxWidth = `${available}px`;
              toolbar.style.left = `${Math.max(left, Math.min(anchor.left, right - toolbar.offsetWidth))}px`;
              toolbar.style.right = "auto";
            }
          } else {
            toolbar.style.top = `${anchor.bottomLimit === undefined ? anchor.top : Math.max(0, anchor.bottomLimit - toolbar.offsetHeight)}px`;
            toolbar.style.left = `${anchor.left}px`;
          }
        }
        setVisible(Boolean(anchor));
        frame = requestAnimationFrame(trackCursor);
      };
      trackCursor();
      return () => cancelAnimationFrame(frame);
    }
    const parent = toolbar?.offsetParent;
    if (!toolbar || !(parent instanceof HTMLElement)) return;
    let frame = 0;
    const measure = () => {
      const container = parent.getBoundingClientRect();
      const scroll = parent.querySelector(".cm-scroller");
      const bounds = scroll?.getBoundingClientRect() ?? container;
      const gutter = parent
        .querySelector(".cm-gutters")
        ?.getBoundingClientRect();
      const leftEdge =
        Math.max(0, bounds.left, gutter?.right ?? bounds.left) + 8;
      const rightEdge = Math.min(window.innerWidth, bounds.right) - 8;
      const topEdge = Math.max(0, bounds.top) + 8;
      let bottomEdge = Math.min(window.innerHeight, bounds.bottom) - 8;
      const width = Math.max(0, Math.min(256, rightEdge - leftEdge));
      const anchor = getAnchor
        ? getAnchor()
        : {
            top: container.top + position.top,
            left: container.left + position.left,
          };
      const left = Math.max(
        leftEdge,
        Math.min(anchor?.left ?? leftEdge, rightEdge - width),
      );
      for (const drawer of document.querySelectorAll<HTMLElement>(
        '[data-chat-drawer-panel="true"]',
      )) {
        if (drawer.closest('[data-drawer-presence="hidden"]')) continue;
        const style = getComputedStyle(drawer);
        if (style.visibility === "hidden" || Number(style.opacity) === 0)
          continue;
        const rect = drawer.getBoundingClientRect();
        const clip = drawer
          .closest('[data-chat-drawer-clip="true"]')
          ?.getBoundingClientRect();
        const top = Math.max(rect.top, clip?.top ?? rect.top);
        const bottom = Math.min(rect.bottom, clip?.bottom ?? rect.bottom);
        const drawerLeft = Math.max(rect.left, clip?.left ?? rect.left);
        const drawerRight = Math.min(rect.right, clip?.right ?? rect.right);
        if (
          drawerRight > left &&
          drawerLeft < left + width &&
          bottom > topEdge &&
          top < bottomEdge &&
          bottom > top &&
          drawerRight > drawerLeft
        ) {
          bottomEdge = Math.min(bottomEdge, top - 8);
        }
      }
      const maxHeight = Math.max(0, bottomEdge - topEdge);
      const set = (
        key: "width" | "maxHeight" | "top" | "left" | "visibility",
        value: string,
      ) => {
        if (toolbar.style[key] !== value) toolbar.style[key] = value;
      };
      set("width", `${width}px`);
      set("maxHeight", `${maxHeight}px`);
      const height = Math.min(toolbar.scrollHeight + 2, maxHeight);
      const top = Math.max(
        topEdge,
        Math.min(anchor?.top ?? topEdge, bottomEdge - height),
      );
      set("top", `${top - container.top + parent.scrollTop}px`);
      set("left", `${left - container.left + parent.scrollLeft}px`);
      setVisible(Boolean(anchor && width > 0 && maxHeight > 0));
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [getAnchor, position.top, position.left, setVisible, hasActions]);

  // Read the latest anchor without restarting outside-click handling on every
  // selection change. Opening a nested editor keeps the same selection.
  const focusTarget = useEffectEvent(() => getAnchor?.()?.focusTarget);

  // Dismiss on click outside or Escape
  useEffect(() => {
    const handleOutsideInteraction = (e: Event) => {
      if (e.type === "focusin" && e.target === focusTarget()) return;
      if (
        (e instanceof MouseEvent &&
          (e.button === 2 || (e.ctrlKey && /Mac/.test(navigator.platform)))) ||
        (e.target as Element)?.closest?.('[data-slot="context-menu-content"]')
      )
        return;
      if (
        toolbarRef.current &&
        !toolbarRef.current.contains(e.target as Node)
      ) {
        onDismiss("outside");
      }
    };
    const owner = document.activeElement?.closest(
      ".cm-editor, [data-preview-pane]",
    );
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        canHandleEscape(e) &&
        (chatMenuOpen || ownsKey(e, owner) || ownsKey(e, toolbarRef.current)) &&
        !(e.target as Element)?.closest?.('[data-slot="context-menu-content"]')
      ) {
        consumeKey(e);
        if (chatMenuOpen) returnToActions();
        else onDismiss("escape");
      }
    };
    // While choosing a chat, handle Escape before CodeMirror clears its selection.
    document.addEventListener("keydown", handleKeyDown, chatMenuOpen);
    document.addEventListener("focusin", handleOutsideInteraction, true);
    // Delay only pointer dismissal to ignore the click that created the selection.
    const timer = setTimeout(() => {
      document.addEventListener("mousedown", handleOutsideInteraction, true);
    }, 100);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", handleOutsideInteraction, true);
      document.removeEventListener("focusin", handleOutsideInteraction, true);
      document.removeEventListener("keydown", handleKeyDown, chatMenuOpen);
    };
  }, [onDismiss, chatMenuOpen, returnToActions]);

  if (!hasActions) return null;

  const sendSelection = (tabId: string) => {
    if (
      selectionContext &&
      projectRoot &&
      pinSelectionToChat(tabId, selectionContext, projectRoot)
    )
      onDismiss("outside");
  };
  const sendButton = (
    <button
      ref={sendButtonRef}
      aria-label={SEND_TO_CHAT_LABEL}
      aria-haspopup={targets.length > 1 ? "menu" : undefined}
      onClick={(event) => {
        if (targets.length === 1) sendSelection(targets[0].tab.id);
        else showChatChoices(event.detail === 0);
      }}
      onKeyDown={(event) => {
        if (
          targets.length > 1 &&
          (event.key === "ArrowRight" || event.key === "ArrowDown")
        ) {
          event.preventDefault();
          showChatChoices(true);
        }
      }}
      className="flex w-full items-center gap-2.5 whitespace-nowrap px-3 py-1.5 text-left text-foreground text-sm transition-colors hover:bg-muted"
    >
      <MessagesSquareIcon className="size-4 shrink-0 text-muted-foreground" />
      <span
        className="transition-opacity duration-200 motion-reduce:transition-none"
        style={{ opacity: expanded ? 1 : 0 }}
      >
        {SEND_TO_CHAT_LABEL}
      </span>
      {targets.length === 1 ? (
        <Badge
          variant="secondary"
          className="ml-auto shrink-0 px-1.5 py-0 text-[10px]"
          style={{ opacity: expanded ? 1 : 0 }}
        >
          {targets[0].location}
        </Badge>
      ) : (
        <ChevronRightIcon
          className="ml-auto size-3.5 shrink-0"
          style={{ opacity: expanded ? 1 : 0 }}
        />
      )}
    </button>
  );

  const toolbar = (
    <div
      ref={toolbarRef}
      data-selection-toolbar="true"
      data-comment-toolbar={commentColor ? "" : undefined}
      data-ui-surface="popover"
      data-expanded={expanded}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={(event) => {
        if (event.currentTarget.contains(event.target as Node))
          setFocused(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocused(false);
      }}
      className={cn(
        selectionSurfaceClassName,
        "absolute z-50 w-64 overflow-y-auto overflow-x-hidden py-1 transition-[width] duration-200 ease-[cubic-bezier(0.2,0,0.2,1)] motion-reduce:transition-none",
      )}
      style={{
        position: getAnchor ? "fixed" : "absolute",
        width: getAnchor
          ? chatMenuOpen
            ? 256
            : expanded
              ? expandedWidth
              : 42
          : undefined,
        visibility: getAnchor ? "hidden" : undefined,
        top: position.top,
        left: position.left,
      }}
    >
      {chatMenuOpen ? (
        <>
          <button
            aria-label="Back to selection actions"
            onClick={returnToActions}
            className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-foreground text-sm transition-colors hover:bg-muted"
          >
            <ChevronLeftIcon className="size-4 shrink-0 text-muted-foreground" />
            <span>{SEND_TO_CHAT_LABEL}</span>
          </button>
          <div role="separator" className="mx-2 my-1 h-px bg-border" />
          <div
            ref={chatMenuRef}
            role="menu"
            aria-label="Send selection to chat"
            data-selection-chat-menu="true"
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                event.stopPropagation();
                returnToActions();
                return;
              }
              const items = [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  '[role="menuitem"]',
                ),
              ];
              const index = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next =
                event.key === "ArrowDown"
                  ? (index + 1) % items.length
                  : event.key === "ArrowUp"
                    ? (index - 1 + items.length) % items.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? items.length - 1
                        : null;
              if (next !== null) {
                event.preventDefault();
                event.stopPropagation();
                items[next]?.focus();
              }
            }}
          >
            {targets.map(({ tab, location }, index) => (
              <button
                key={tab.id}
                role="menuitem"
                tabIndex={index === 0 ? 0 : -1}
                className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-foreground text-sm outline-hidden hover:bg-muted focus:bg-muted"
                onClick={() => sendSelection(tab.id)}
              >
                <SessionStatusIndicator status={getStatus(tab)} />
                <span className="min-w-0 flex-1 truncate">
                  {tab.title || "New chat"}
                </span>
                <Badge
                  variant="secondary"
                  className="shrink-0 px-1.5 py-0 text-[10px]"
                >
                  {location}
                </Badge>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          {hasSendToChat && sendButton}
          {hasSendToChat && hasAnnotationActions && (
            <div role="separator" className="mx-2 my-1 h-px bg-border" />
          )}
          {hasPalette && (
            <div
              aria-label="Color"
              role="group"
              className={cn(
                "flex items-center px-1",
                expanded ? "justify-between gap-px" : "justify-center",
              )}
            >
              {(expanded ? paletteColors : [selectedColor]).map((color) => {
                const label =
                  color === "gray"
                    ? "Graphite"
                    : color[0].toUpperCase() + color.slice(1);
                return (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Set color to ${label}`}
                    aria-pressed={color === selectedColor}
                    aria-disabled={commentColorsDisabled || undefined}
                    title={label}
                    className="group flex size-8 min-w-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-ring aria-disabled:opacity-50"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => chooseColor(color)}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-3 shrink-0 rounded-full border border-foreground/20 ring-offset-1 ring-offset-background",
                        color === selectedColor
                          ? "ring-1 ring-foreground"
                          : !commentColorsDisabled &&
                              "group-hover:ring-1 group-hover:ring-muted-foreground/60",
                      )}
                      style={{
                        backgroundColor:
                          color === "yellow"
                            ? commentColors.yellow.card
                            : commentColors[color].stroke,
                      }}
                    />
                  </button>
                );
              })}
            </div>
          )}
          {groupedActions.length > 0 && (
            <div className="flex flex-col">
              {groupedActions.map((action, index) => (
                <Fragment key={action.id}>
                  {index > 0 &&
                    groupedActions[index - 1].isAI !== action.isAI && (
                      <div
                        role="separator"
                        className="mx-2 my-1 h-px bg-border"
                      />
                    )}
                  <Hint content={action.description}>
                    <button
                      aria-label={
                        confirmingAction === action.id
                          ? action.confirmation?.accessibleLabel
                          : action.label
                      }
                      aria-disabled={action.disabled || undefined}
                      aria-busy={action.busy || undefined}
                      aria-description={action.description}
                      data-confirming={
                        action.confirmation
                          ? confirmingAction === action.id
                          : undefined
                      }
                      onClick={() => {
                        if (action.disabled) return;
                        if (
                          action.confirmation &&
                          confirmingAction !== action.id
                        ) {
                          setConfirmingAction(action.id);
                          return;
                        }
                        setConfirmingAction(null);
                        if (action.id === "highlight")
                          onHighlight?.(selectedColor);
                        else onAction(action.id);
                      }}
                      className={cn(
                        "flex items-center gap-2.5 whitespace-nowrap px-3 py-1.5 text-left text-foreground text-sm transition-colors",
                        action.disabled
                          ? "cursor-default opacity-50"
                          : "hover:bg-muted",
                        action.confirmation && "trash-context-menu-item",
                      )}
                    >
                      {action.confirmation ? (
                        <>
                          <span className="trash-menu-label" aria-hidden="true">
                            <span className="size-4 shrink-0 text-muted-foreground">
                              {action.icon}
                            </span>
                            <span style={{ opacity: expanded ? 1 : 0 }}>
                              {action.label}
                            </span>
                          </span>
                          <span
                            className="trash-menu-confirmation"
                            aria-hidden="true"
                          >
                            {action.icon}
                            {action.confirmation.label}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="size-4 shrink-0 text-muted-foreground">
                            {action.icon}
                          </span>
                          <span
                            aria-hidden="true"
                            className="transition-opacity duration-200 motion-reduce:transition-none"
                            style={{ opacity: expanded ? 1 : 0 }}
                          >
                            {action.label}
                          </span>
                        </>
                      )}
                      {action.hint && expanded && (
                        <span className="ml-auto text-muted-foreground text-xs">
                          {action.hint}
                        </span>
                      )}
                    </button>
                  </Hint>
                </Fragment>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
  return getAnchor ? createPortal(toolbar, document.body) : toolbar;
}

export function previewSelectionToolbarAnchor(
  rect: Pick<DOMRectReadOnly, "top" | "right" | "bottom" | "left">,
  viewport: DOMRectReadOnly,
) {
  const top = Math.max(0, viewport.top);
  const bottom = Math.min(window.innerHeight, viewport.bottom);
  const left = Math.max(0, viewport.left);
  const right = Math.min(window.innerWidth, viewport.right);
  if (
    rect.bottom <= rect.top ||
    rect.right <= rect.left ||
    bottom - top <= 16 ||
    right - left <= 16 ||
    rect.bottom <= top ||
    rect.top >= bottom ||
    rect.right <= left ||
    rect.left >= right
  )
    return null;
  return {
    top: rect.top,
    left: rect.left - 42 - 8,
    bounds: {
      top: top + 8,
      bottom: bottom - 8,
      left: left + 8,
      right: right - 8,
    },
  };
}

export function CommentSelectionToolbar({
  comment,
  getAnchor,
  onDismiss,
  onColor,
  onEdit,
  onDelete,
}: {
  comment: InlineEditorComment;
  getAnchor: NonNullable<ComponentProps<typeof SelectionToolbar>["getAnchor"]>;
  onDismiss: ComponentProps<typeof SelectionToolbar>["onDismiss"];
  onColor: (color: CommentColor) => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const highlight = isCommentHighlight(comment);
  const actions: ToolbarAction[] = [];
  if (highlight && onDelete)
    actions.push({
      id: "remove",
      label: "Remove highlight",
      isAI: false,
      icon: <EraserIcon className="size-4 shrink-0" />,
      confirmation: {
        label: "Delete?",
        accessibleLabel: "Confirm delete highlight",
      },
    });
  if (highlight && onEdit)
    actions.push({
      id: "comment",
      label: "Add comment",
      isAI: false,
      icon: <MessageSquareTextIcon className="size-4" />,
    });
  return (
    <SelectionToolbar
      position={{ top: 0, left: 0 }}
      getAnchor={getAnchor}
      contextLabel={highlight ? "Highlight" : "Comment"}
      actions={actions}
      commentColor={comment.color ?? "yellow"}
      onCommentColor={onColor}
      onDismiss={onDismiss}
      onAction={(id) => {
        if (id === "comment") onEdit?.();
        if (id === "remove") onDelete?.();
      }}
    />
  );
}
