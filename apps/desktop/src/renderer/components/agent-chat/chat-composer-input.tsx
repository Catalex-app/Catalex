import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useLayoutEffect,
  useRef,
} from "react";
import { ArrowUpIcon, SquareIcon } from "lucide-react";
import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { cn } from "@/lib/utils";
import { isComposingKey, consumeKey } from "@/lib/keyboard-events";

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
  leading,
  controls,
  submit,
  ...props
}: ComponentProps<"textarea"> & {
  textareaRef?: Ref<HTMLTextAreaElement>;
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
        data-chat-composer-toolbar
        className="flex shrink-0 items-center justify-between gap-2 px-2 pb-2"
      >
        <div className="min-w-0">{leading}</div>
        <div className="flex min-w-0 shrink-0 items-center gap-2">
          {controls}
          {submit}
        </div>
      </div>
    </>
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
  controls: ReactNode;
  leading?: ReactNode;
  notice?: ReactNode;
  focusKey?: string;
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
  controls,
  leading,
  notice,
  focusKey,
}: ControlledChatComposerProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (textarea.current) {
      textarea.current.style.height = "auto";
      textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 160)}px`;
    }
  }, [value]);
  useLayoutEffect(() => {
    if (focusKey) textarea.current?.focus();
  }, [focusKey]);
  return (
    <div className="relative flex min-h-0 flex-col p-3">
      {notice}
      <ChatComposerSurface className="border-input bg-muted/30 focus-within:border-ring focus-within:bg-background">
        <ChatComposerInput
          textareaRef={textarea}
          aria-label={label}
          value={value}
          placeholder={placeholder}
          disabled={busy}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          onKeyDown={(e) => {
            if (
              !isComposingKey(e) &&
              !e.defaultPrevented &&
              e.key === "Enter" &&
              !e.shiftKey
            ) {
              consumeKey(e);
              if (!disabled && !busy && value.trim()) onSubmit();
            }
          }}
          leading={leading}
          controls={controls}
          submit={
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
          }
        />
      </ChatComposerSurface>
    </div>
  );
}
