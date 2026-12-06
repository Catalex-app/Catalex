import {
  ContextBadge,
  ContextBadgeList,
  type ChatContextBadge,
} from "./context-badge-list";
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ArrowUpIcon, MinusIcon, PlusIcon, SquareIcon } from "lucide-react";
import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { cn } from "@/lib/utils";
import { isComposingKey, consumeKey } from "@/lib/keyboard-events";
import { selectionPlaceholder } from "@/lib/prompt-library";

const MINI_INPUT_TEXT = "app-scrollbar-rail pr-2 pl-1.5 text-sm leading-[18px]";

function updateMiniTextFade(textarea: HTMLTextAreaElement) {
  textarea.toggleAttribute(
    "data-mini-text-fade",
    !!textarea.value &&
      textarea.clientHeight > 0 &&
      textarea.scrollHeight - textarea.scrollTop - textarea.clientHeight > 1,
  );
}

/** Autosize content after width changes, including drawer/workspace transfers. */
export function useChatTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxHeight: number,
  { minHeight = 0, mini = false }: { minHeight?: number; mini?: boolean } = {},
) {
  const resize = useCallback(
    (element: HTMLTextAreaElement | null = ref.current) => {
      if (!element) return;
      element.style.height = "auto";
      // Placeholder wrapping during the zero-width transfer must not size an empty input.
      const content = element.value || mini ? element.scrollHeight : 0;
      const height = `${Math.min(Math.max(minHeight, content), maxHeight)}px`;
      element.style.height = height;
      if (mini) {
        element.parentElement?.style.setProperty("--mini-input-height", height);
        updateMiniTextFade(element);
      }
    },
    [ref, minHeight, maxHeight, mini],
  );
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    resize(element);
    let width = element.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth === width) {
        if (mini) updateMiniTextFade(element);
        return;
      }
      width = element.offsetWidth;
      resize(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, value, resize, mini]);
  return resize;
}

export function ChatComposerContainer({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-chat-composer-frame=""
      {...props}
      className={cn("relative flex min-h-0 flex-col p-3", className)}
    />
  );
}

/** Shared prompt shelf: folded prompts float above Half's composer. */
export function ChatPromptShelf({
  expanded,
  full = false,
  children,
}: {
  expanded: boolean;
  full?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-prompt-shelf={expanded ? "expanded" : "folded"}
      aria-hidden={full && !expanded ? true : undefined}
      inert={full && !expanded}
      className={cn(
        "pointer-events-none relative z-10 mb-2 shrink-0 transition-[margin-top,opacity,visibility] duration-200 ease-out motion-reduce:transition-none [&>[data-prompt-suggestions]]:pointer-events-auto",
        expanded ? "mt-0" : "-mt-[38px]",
        full && !expanded && "invisible opacity-0",
      )}
    >
      {children}
    </div>
  );
}

export function ChatComposerSurface({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-chat-composer-surface="true"
      className={cn(
        "flex min-h-0 w-full flex-col rounded-xl border transition-colors",
        className,
      )}
      {...props}
    />
  );
}
/** Full composer input. Leading shortcuts fold behind a toggle when space runs out. */
export function ChatComposerInput({
  textareaRef,
  leading,
  controls,
  submit,
  className,
  ...props
}: ComponentProps<"textarea"> & {
  textareaRef?: Ref<HTMLTextAreaElement>;
  leading?: ReactNode;
  controls?: ReactNode;
  submit: ReactNode;
}) {
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const showShortcuts = !compact || shortcutsOpen;
  const hasLeading = leading != null && leading !== false;

  useLayoutEffect(() => {
    if (!toolbar) {
      setShortcutsOpen(false);
      return;
    }
    const shortcuts = toolbar.querySelector<HTMLElement>(
      "[data-composer-shortcuts]",
    );
    const controls = toolbar.querySelector<HTMLElement>(
      "[data-composer-controls]",
    );
    const submit = toolbar.querySelector<HTMLElement>("[data-composer-submit]");
    if (!shortcuts || !controls || !submit) return;
    const measure = () => {
      const style = getComputedStyle(toolbar);
      const available =
        toolbar.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      const shortcutsWidth = shortcuts.offsetWidth;
      const controlsWidth = controls.offsetWidth;
      toolbar.style.setProperty(
        "--composer-shortcuts-width",
        `${shortcutsWidth}px`,
      );
      toolbar.style.setProperty(
        "--composer-controls-width",
        `${controlsWidth}px`,
      );
      toolbar.style.setProperty(
        "--composer-submit-width",
        `${submit.offsetWidth}px`,
      );
      const next =
        shortcutsWidth > 0 && shortcutsWidth + controlsWidth + 8 > available;
      setCompact(next);
      if (!next) setShortcutsOpen(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [toolbar, shortcuts, controls, submit])
      observer.observe(element);
    return () => observer.disconnect();
  }, [toolbar]);

  return (
    <>
      <textarea
        {...props}
        ref={textareaRef}
        data-chat-composer-input="true"
        className={cn(
          "app-scrollbar app-scrollbar-rail max-h-40 min-h-0 resize-none overflow-x-hidden bg-transparent pt-[13px] pr-2 pb-[3px] pl-3 text-sm outline-none placeholder:text-muted-foreground",
          props.value ? "overflow-y-auto" : "overflow-y-hidden",
          className,
        )}
        rows={1}
      />
      <div
        ref={setToolbar}
        data-chat-composer-toolbar
        className="relative flex shrink-0 items-center justify-end px-2 pb-2 [--composer-collapse-ease:cubic-bezier(0.8,0,0.6,1)]"
        onBlur={(event) => {
          if (
            shortcutsOpen &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            setShortcutsOpen(false);
        }}
        onKeyDown={(event) => {
          if (!shortcutsOpen || event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          setShortcutsOpen(false);
          toggleRef.current?.focus({ preventScroll: true });
        }}
      >
        <div className="flex min-h-7 min-w-6 flex-1 items-center overflow-x-clip">
          {hasLeading && (
            <div
              data-composer-shortcuts-track
              className={cn(
                "relative flex h-7 shrink-0 items-center overflow-hidden transition-[width] duration-200 motion-reduce:transition-none",
                showShortcuts
                  ? "w-(--composer-shortcuts-width) ease-in-out"
                  : "w-6 ease-(--composer-collapse-ease)",
                shortcutsOpen &&
                  "w-[calc(var(--composer-shortcuts-width)+1.5rem)]",
              )}
            >
              <button
                ref={toggleRef}
                type="button"
                aria-label={
                  shortcutsOpen
                    ? "Hide composer shortcuts"
                    : "Show composer shortcuts"
                }
                aria-expanded={shortcutsOpen}
                aria-hidden={!compact || undefined}
                inert={!compact}
                onClick={() => setShortcutsOpen((open) => !open)}
                className={cn(
                  "absolute left-0 z-10 flex h-7 w-6 items-center justify-center rounded-md text-muted-foreground transition-opacity duration-100 hover:bg-muted hover:text-foreground motion-reduce:transition-none",
                  compact
                    ? "delay-100 ease-(--composer-collapse-ease)"
                    : "opacity-0",
                )}
              >
                {shortcutsOpen ? (
                  <MinusIcon className="size-3.5" aria-hidden="true" />
                ) : (
                  <PlusIcon className="size-3.5" aria-hidden="true" />
                )}
              </button>
              <div
                data-composer-shortcuts
                aria-hidden={!showShortcuts || undefined}
                inert={!showShortcuts}
                // A chosen shortcut opens its own picker, so fold the row again.
                onClickCapture={() => setShortcutsOpen(false)}
                className={cn(
                  "flex w-max shrink-0 items-center whitespace-nowrap transition-[opacity,translate] duration-100 motion-reduce:transition-none",
                  compact && "translate-x-6",
                  showShortcuts
                    ? "delay-75"
                    : "opacity-0 delay-25 ease-(--composer-collapse-ease)",
                )}
              >
                {leading}
              </div>
            </div>
          )}
        </div>

        {/* Reserve space for Send even while the agent controls fade. */}
        <div
          aria-hidden="true"
          className={cn(
            "shrink-0 transition-[width] duration-200 motion-reduce:transition-none",
            shortcutsOpen
              ? "w-(--composer-submit-width) ease-in-out"
              : "w-(--composer-controls-width) ease-(--composer-collapse-ease)",
          )}
        />
        <div
          data-composer-controls
          className={cn(
            "absolute right-2 flex min-w-0 max-w-[calc(100%-2.5rem)] items-center gap-1",
            // Let clicks pass through the space behind the fading controls.
            shortcutsOpen &&
              "pointer-events-none [&>[data-composer-submit]]:pointer-events-auto",
          )}
        >
          <div
            data-composer-agent-controls
            aria-hidden={shortcutsOpen || undefined}
            inert={shortcutsOpen}
            className={cn(
              "min-w-0 transition-opacity duration-200 motion-reduce:transition-none",
              shortcutsOpen
                ? "opacity-0 ease-in-out"
                : "ease-(--composer-collapse-ease)",
            )}
          >
            {controls}
          </div>
          {submit}
        </div>
      </div>
    </>
  );
}

/** Mini composer input. Controls move below once the draft needs the width. */
export function ChatComposerMiniInput({
  textareaRef,
  controls,
  className,
  onScroll,
  ...props
}: ComponentProps<"textarea"> & {
  textareaRef?: Ref<HTMLTextAreaElement>;
  controls: ReactNode;
}) {
  const measureRef = useRef<HTMLSpanElement>(null);
  const [controlsBelow, setControlsBelow] = useState(false);
  const value = typeof props.value === "string" ? props.value : "";
  useLayoutEffect(() => {
    const measure = measureRef.current;
    if (!measure) return;
    const update = () =>
      setControlsBelow(
        value.includes("\n") || measure.scrollWidth > measure.clientWidth,
      );
    update();
    const observer = new ResizeObserver(update);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [value]);
  return (
    <div
      data-chat-composer-mini
      className={cn(
        "@container/mini-composer grid shrink-0 grid-cols-[minmax(0,1fr)_auto] grid-rows-[var(--mini-input-height,1.75rem)_var(--mini-controls-space,0px)] items-end gap-x-1 py-2 pe-(--mini-controls-inset) pl-1.5 transition-[grid-template-rows] duration-150 ease-out [--mini-controls-inset:0.5rem] motion-reduce:transition-none",
        controlsBelow && "[--mini-controls-space:2rem]",
      )}
    >
      {/* Keep measuring the inline width after the draft grows wider. */}
      <span
        ref={measureRef}
        aria-hidden="true"
        className={cn(
          "invisible col-start-1 row-start-1 h-0 overflow-hidden whitespace-pre",
          MINI_INPUT_TEXT,
        )}
      >
        {value.split("\n", 1)[0]}
      </span>
      <textarea
        {...props}
        ref={textareaRef}
        data-chat-composer-input="true"
        onScroll={(event) => {
          updateMiniTextFade(event.currentTarget);
          onScroll?.(event);
        }}
        className={cn(
          "app-scrollbar col-start-1 row-start-1 max-h-full min-w-0 resize-none self-start justify-self-stretch overflow-x-hidden bg-transparent py-[5px] outline-none [--scrollbar-rail-inset:4px] placeholder:truncate placeholder:text-muted-foreground",
          MINI_INPUT_TEXT,
          value ? "overflow-y-auto" : "overflow-y-hidden",
          controlsBelow &&
            "col-end-3 [--scrollbar-rail-extension:var(--mini-controls-inset)]",
          className,
        )}
        rows={1}
      />
      <div className="col-start-2 row-span-2 row-start-1 flex items-center gap-1">
        {controls}
      </div>
    </div>
  );
}
export interface ControlledChatComposerProps {
  contexts?: ChatContextBadge[];
  isLiveContext?: (context: ChatContextBadge) => boolean;
  onRemoveContext?: (context: ChatContextBadge) => void;
  onActivateContext?: (context: ChatContextBadge) => void;
  onPinContext?: (context: ChatContextBadge) => void;
  onPreviewContext?: (context?: ChatContextBadge) => void;
  value: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onBlur?: () => void;
  placeholder?: string;
  label?: string;
  busy: boolean;
  disabled?: boolean;
  inputDisabled?: boolean;
  hideInput?: boolean;
  controls: ReactNode;
  leading?: ReactNode;
  notice?: ReactNode;
  promptBar?: ReactNode;
  focusKey?: string;
  mini?: boolean;
  expanded?: boolean;
}
/** Controlled presentation only: no author chat/session or editing capabilities. */
export function ControlledChatComposer({
  contexts = [],
  isLiveContext,
  onRemoveContext,
  onActivateContext,
  onPinContext,
  onPreviewContext,
  value,
  onChange,
  onSubmit,
  onStop,
  onBlur,
  placeholder = "Ask me anything",
  label = "Message",
  busy,
  disabled,
  inputDisabled,
  hideInput = false,
  controls,
  leading,
  notice,
  promptBar,
  focusKey,
  mini = false,
  expanded = false,
}: ControlledChatComposerProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useChatTextareaAutosize(textarea, value, mini ? 48 : 160, {
    minHeight: mini ? 0 : 40,
    mini,
  });
  useLayoutEffect(() => {
    if (focusKey) textarea.current?.focus();
  }, [focusKey]);
  if (hideInput) return null;
  const submit = (
    <TooltipIconButton
      data-composer-submit
      tooltip={busy ? "Stop" : "Send"}
      aria-label={busy ? "Stop" : "Send"}
      side="top"
      variant={busy ? "secondary" : "default"}
      size="icon"
      className="size-7 shrink-0 rounded-full"
      onClick={busy ? onStop : onSubmit}
      disabled={!busy && (disabled || !value.trim())}
    >
      {busy ? (
        <SquareIcon className="size-3 fill-current" />
      ) : (
        <ArrowUpIcon className="size-3.5" />
      )}
    </TooltipIconButton>
  );
  const inputProps = {
    textareaRef: textarea,
    "aria-label": label,
    value,
    placeholder: selectionPlaceholder(contexts, placeholder),
    disabled: busy || inputDisabled,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
      onChange(e.target.value),
    onBlur,
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (
        !isComposingKey(e) &&
        !e.defaultPrevented &&
        e.key === "Enter" &&
        !e.shiftKey
      ) {
        consumeKey(e);
        if (!disabled && !busy && value.trim()) onSubmit();
      }
    },
  };
  const contextRow = (
    <ContextBadgeList
      contexts={contexts}
      maxRows={expanded ? 3 : 2}
      className={expanded ? undefined : "shrink"}
      isLive={isLiveContext ?? (() => false)}
      renderContext={(context) => (
        <ContextBadge
          context={context}
          onActivate={onActivateContext && (() => onActivateContext(context))}
          onRemove={onRemoveContext && (() => onRemoveContext(context))}
          onRemoveMouseDown={(event) => {
            event.stopPropagation();
            if (
              event.currentTarget.ownerDocument.activeElement ===
              textarea.current
            )
              event.preventDefault();
          }}
          onPin={onPinContext && (() => onPinContext(context))}
          onPreview={onPreviewContext && (() => onPreviewContext(context))}
          onPreviewEnd={onPreviewContext && (() => onPreviewContext())}
        />
      )}
    />
  );
  return (
    <ChatComposerContainer>
      {promptBar}
      {notice}
      <ChatComposerSurface className="border-input bg-muted/30 focus-within:border-ring focus-within:bg-background">
        {contextRow}
        {mini ? (
          <ChatComposerMiniInput
            {...inputProps}
            controls={
              <>
                {controls}
                {submit}
              </>
            }
          />
        ) : (
          <ChatComposerInput
            {...inputProps}
            leading={leading}
            controls={controls}
            submit={submit}
          />
        )}
      </ChatComposerSurface>
    </ChatComposerContainer>
  );
}
