import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";
import { ArrowUpIcon, SquareIcon } from "lucide-react";
import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { cn } from "@/lib/utils";
import { isComposingKey, consumeKey } from "@/lib/keyboard-events";

/** Autosize content after width changes, including drawer/workspace transfers. */
export function useChatTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxHeight: number,
) {
  const resize = useCallback(
    (element: HTMLTextAreaElement | null = ref.current) => {
      if (!element) return;
      element.style.height = "auto";
      // Placeholder wrapping during the zero-width transfer must not size an empty input.
      if (element.value)
        element.style.height = `${Math.min(element.scrollHeight, maxHeight)}px`;
    },
    [ref, maxHeight],
  );
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    resize(element);
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      resize(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, value, resize]);
  return resize;
}

export function ChatComposerContainer({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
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
      data-prompt-shelf=""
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
export function ChatComposerInput({
  textareaRef,
  toolbarRef,
  leading,
  controls,
  submit,
  ...props
}: ComponentProps<"textarea"> & {
  textareaRef?: Ref<HTMLTextAreaElement>;
  toolbarRef?: Ref<HTMLDivElement>;
  leading?: ReactNode;
  controls?: ReactNode;
  submit: ReactNode;
}) {
  return (
    <>
      <textarea
        {...props}
        ref={textareaRef}
        data-chat-composer-input="true"
        className="scrollbar-none max-h-40 min-h-10 w-full shrink-0 resize-none overflow-y-auto overflow-x-hidden bg-transparent px-4 py-2 text-sm outline-none placeholder:text-muted-foreground"
        rows={1}
      />
      <div
        ref={toolbarRef}
        data-chat-composer-toolbar
        className="flex shrink-0 items-center justify-between gap-2 px-2 pb-2"
      >
        <div className="min-w-0">{leading}</div>
        <div
          data-composer-controls
          className="flex min-w-0 shrink-0 items-center gap-2"
        >
          {controls}
          {submit}
        </div>
      </div>
    </>
  );
}
export function ChatComposerMiniInput({
  textareaRef,
  controls,
  ...props
}: ComponentProps<"textarea"> & {
  textareaRef?: Ref<HTMLTextAreaElement>;
  controls: ReactNode;
}) {
  return (
    <div
      data-chat-composer-mini
      className="flex shrink-0 items-end gap-1 px-2 py-2"
    >
      <textarea
        {...props}
        ref={textareaRef}
        data-chat-composer-input="true"
        className="scrollbar-none max-h-12 min-h-8 flex-1 resize-none overflow-y-auto overflow-x-hidden bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
        rows={1}
      />
      <div className="flex shrink-0 items-center gap-2">{controls}</div>
    </div>
  );
}
export interface ControlledChatComposerProps {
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
  controls: ReactNode;
  leading?: ReactNode;
  notice?: ReactNode;
  promptBar?: ReactNode;
  focusKey?: string;
  mini?: boolean;
}
/** Controlled presentation only: no author chat/session or editing capabilities. */
export function ControlledChatComposer({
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
  controls,
  leading,
  notice,
  promptBar,
  focusKey,
  mini = false,
}: ControlledChatComposerProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useChatTextareaAutosize(textarea, value, mini ? 48 : 160);
  useLayoutEffect(() => {
    if (focusKey) textarea.current?.focus();
  }, [focusKey]);
  const submit = (
    <TooltipIconButton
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
    placeholder,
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
  return (
    <ChatComposerContainer>
      {promptBar}
      {notice}
      <ChatComposerSurface className="border-input bg-muted/30 focus-within:border-ring focus-within:bg-background">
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
