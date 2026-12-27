import {
  resolveChatContextProvider,
  isExtensionChatContext,
  useChatContextAvailable,
} from "@/lib/extensions/chat-context-providers";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  type MouseEvent,
} from "react";
import "./context-badge-list.css";

import {
  badgeTrackId,
  isSelectionRangeContextLabel,
  type ChatContextBadge,
} from "@/lib/chat-context";
import { FileIcon, PinIcon, XIcon } from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { ChatImagePreview } from "./chat-image-preview";
import { cn } from "@/lib/utils";
export type { ChatContextBadge } from "@/lib/chat-context";

interface Entry {
  id: number;
  context: ChatContextBadge;
  content: ReactNode;
  animateEntrance: boolean;
  attention: boolean;
  exitingAt?: number;
}

const EXIT_MS = 120;
const BADGE_ROW_HEIGHT = 22;
const keyOf = (context: ChatContextBadge) => {
  const trackId = badgeTrackId(context);
  return trackId === undefined
    ? (context.selectionKey ?? `${context.label}\u0000${context.selectedText}`)
    : `track:${trackId}`;
};

/** Preserve badge identity while a live selection changes or becomes pinned. */
export function ContextBadgeList({
  contexts,
  compact = false,
  maxRows,
  className,
  isLive,
  renderContext,
}: {
  contexts: ChatContextBadge[];
  compact?: boolean;
  maxRows?: number;
  className?: string;
  isLive: (context: ChatContextBadge) => boolean;
  renderContext: (context: ChatContextBadge, index: number) => ReactNode;
}) {
  const scrollable = maxRows !== undefined;
  const nextId = useRef(0);
  const [previousContexts, setPreviousContexts] = useState(contexts);
  const [entries, setEntries] = useState<Entry[]>(() =>
    contexts.map((context, index) => ({
      id: nextId.current++,
      context,
      animateEntrance: true,
      attention: false,
      content: renderContext(context, index),
    })),
  );
  const shellRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const heightAnimation = useRef<Animation | null>(null);
  const positions = useRef(new Map<number, { left: number; top: number }>());

  // Derive presence before React commits, so removals retain their layout for
  // the fade and rapid replacements never flash an empty context row.
  if (previousContexts !== contexts) {
    const available = [...entries];
    const exactMatches = contexts.map((context) => {
      const match = available.findIndex(
        (entry) => keyOf(entry.context) === keyOf(context),
      );
      return match < 0 ? undefined : available.splice(match, 1)[0];
    });
    const next = contexts.map((context, index) => {
      let prior = exactMatches[index];
      if (!prior && isLive(context)) {
        let match = available.findIndex(
          (entry) => entry.exitingAt === undefined && isLive(entry.context),
        );
        // Reclaim the fading badge when a new drag briefly clears its selection.
        if (match < 0)
          match = available.findIndex((entry) => isLive(entry.context));
        if (match >= 0) prior = available.splice(match, 1)[0];
      }
      return {
        id: prior?.id ?? nextId.current++,
        animateEntrance: prior
          ? prior.exitingAt === undefined && prior.animateEntrance
          : true,
        attention:
          prior?.attention ??
          (entries.length === 0 && index === 0 && isLive(context)),
        context,
        content: renderContext(context, index),
      };
    });
    const retained: Entry[] = [...next];
    for (const old of entries) {
      if (next.some((entry) => entry.id === old.id)) continue;
      const exit = { ...old, exitingAt: old.exitingAt ?? Date.now() };
      retained.splice(Math.min(entries.indexOf(old), retained.length), 0, exit);
    }
    setPreviousContexts(contexts);
    setEntries(retained);
  }

  useEffect(() => {
    const deadlines = entries.flatMap((entry) =>
      entry.exitingAt === undefined ? [] : [entry.exitingAt + EXIT_MS],
    );
    if (!deadlines.length) return;
    const timer = window.setTimeout(
      () => {
        setEntries((current) =>
          current.filter(
            (entry) =>
              entry.exitingAt === undefined ||
              entry.exitingAt + EXIT_MS > Date.now(),
          ),
        );
      },
      Math.max(0, Math.min(...deadlines) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [entries]);

  useLayoutEffect(() => {
    const shell = shellRef.current!;
    const row = rowRef.current!;
    const resize = () => {
      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const measured = row.offsetHeight;
      // Include the 6px gaps between rows and the 12px top padding.
      const target =
        maxRows === undefined
          ? measured
          : Math.min(
              measured,
              BADGE_ROW_HEIGHT * maxRows + (maxRows - 1) * 6 + 12,
            );
      if (shell.style.height !== `${target}px`) {
        const current = shell.getBoundingClientRect().height;
        heightAnimation.current?.cancel();
        shell.style.height = `${target}px`;
        heightAnimation.current =
          !reduced && Math.abs(current - target) > 0.5
            ? shell.animate(
                [{ height: `${current}px` }, { height: `${target}px` }],
                {
                  duration: 220,
                  easing: "cubic-bezier(0.2, 0, 0.2, 1)",
                },
              )
            : null;
      }
      const nextPositions = new Map<number, { left: number; top: number }>();
      for (const element of row.querySelectorAll<HTMLElement>(
        "[data-context-entry]",
      )) {
        const id = Number(element.dataset.contextEntry);
        const next = { left: element.offsetLeft, top: element.offsetTop };
        const previous = positions.current.get(id);
        if (
          !reduced &&
          previous &&
          (previous.left !== next.left || previous.top !== next.top)
        ) {
          element.animate(
            [
              {
                translate: `${previous.left - next.left}px ${previous.top - next.top}px`,
              },
              { translate: "0px 0px" },
            ],
            { duration: 180, easing: "cubic-bezier(0.2, 0, 0.2, 1)" },
          );
        }
        nextPositions.set(id, next);
      }
      positions.current = nextPositions;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(row);
    return () => observer.disconnect();
  }, [entries, maxRows]);

  useEffect(() => () => heightAnimation.current?.cancel(), []);

  return (
    <div
      ref={shellRef}
      data-context-row-shell="true"
      // Leave room for the draft and send controls when height is constrained.
      className={cn(
        "relative shrink-0",
        scrollable
          ? "app-scrollbar app-scrollbar-rail max-h-[max(0px,calc(100%_-_4.5rem))] overflow-y-auto overflow-x-hidden"
          : "overflow-hidden",
        className,
      )}
      style={{ height: 0 }}
    >
      <div
        ref={rowRef}
        className={`relative space-y-1.5 ${compact ? (entries.length ? "pb-1" : "") : `pl-3 ${scrollable ? "pr-2" : "pr-4"} ${entries.length ? "pt-3" : ""}`}`}
      >
        {[
          entries.filter(
            (entry) =>
              isExtensionChatContext(entry.context) ||
              entry.context.attachment ||
              entry.context.imageDataUrl,
          ),
          entries.filter(
            (entry) =>
              !isExtensionChatContext(entry.context) &&
              !entry.context.attachment &&
              !entry.context.imageDataUrl &&
              !entry.context.comment,
          ),
          entries.filter(
            (entry) =>
              !isExtensionChatContext(entry.context) &&
              !entry.context.attachment &&
              !entry.context.imageDataUrl &&
              entry.context.comment,
          ),
        ].map(
          (group, index) =>
            group.length > 0 && (
              <div
                key={index}
                data-context-kind={
                  ["attachment", "selection", "comment"][index]
                }
                className="flex flex-wrap items-center gap-1.5"
              >
                {group.map((entry) => (
                  <div
                    key={entry.id}
                    data-context-entry={entry.id}
                    data-context-enter={entry.animateEntrance}
                    data-context-attention={entry.attention}
                    data-context-presence={
                      entry.exitingAt === undefined ? "present" : "exiting"
                    }
                    className="context-badge-presence inline-flex max-w-full items-center"
                    style={
                      scrollable ? { minHeight: BADGE_ROW_HEIGHT } : undefined
                    }
                    inert={entry.exitingAt !== undefined}
                    aria-hidden={entry.exitingAt !== undefined || undefined}
                  >
                    {entry.exitingAt === undefined
                      ? renderContext(
                          entry.context,
                          contexts.indexOf(entry.context),
                        )
                      : entry.content}
                  </div>
                ))}
              </div>
            ),
        )}
      </div>
    </div>
  );
}

/** The shared composer chip. Embedded messages omit the edit controls. */
export function ContextBadge({
  context: ctx,
  pinned = Boolean(ctx.selectionPinned),
  onActivate,
  onRemove,
  onRemoveMouseDown,
  onPin,
  onPreview,
  onPreviewEnd,
  draftLabel,
  commentColor,
  tooltip,
  className,
}: {
  context: ChatContextBadge;
  pinned?: boolean;
  onActivate?: () => void;
  onRemove?: () => void;
  onRemoveMouseDown?: (event: MouseEvent<HTMLButtonElement>) => void;
  onPin?: () => void;
  onPreview?: () => void;
  onPreviewEnd?: () => void;
  draftLabel?: string | null;
  commentColor?: string;
  tooltip?: string;
  className?: string;
}) {
  const provider = resolveChatContextProvider(ctx);
  const available = useChatContextAvailable(provider);
  const unavailable = !!onRemove && !available;
  const Icon = provider?.icon ?? FileIcon;
  const attachment = Boolean(provider || ctx.attachment);
  const showPin =
    !provider &&
    (onPin || onRemove) &&
    (ctx.comment || isSelectionRangeContextLabel(ctx.label));
  const providerTooltip =
    provider &&
    (unavailable
      ? `${provider.tooltip(ctx)} · Extension unavailable. Saved snapshot only.`
      : provider.tooltip(ctx));
  if (provider && !onActivate) onActivate = () => provider.activate(ctx);
  const badge = ctx.imageDataUrl ? (
    <span
      className="inline-flex max-w-full items-center gap-1 rounded-sm border border-border bg-transparent py-0.5 pr-0.5 pl-1 font-mono text-muted-foreground text-xs transition-colors hover:border-muted-foreground/50 hover:bg-muted/50 hover:text-foreground"
      data-attachment-chip="true"
    >
      <ChatImagePreview
        src={ctx.imageDataUrl}
        sourcePath={ctx.filePath}
        alt={ctx.label}
        label={ctx.label}
        tooltip={attachment ? ctx.filePath : undefined}
        thumbnailClassName="size-4 shrink-0 rounded-sm border-0 object-cover"
      />
      {onRemove && (
        <button
          type="button"
          aria-label="Remove attachment"
          onMouseDown={onRemoveMouseDown}
          onClick={onRemove}
          className="shrink-0 rounded-sm p-0.5 hover:bg-muted-foreground/20"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  ) : (
    <span
      {...(onActivate && {
        role: "button",
        tabIndex: 0,
        "aria-label":
          provider?.ariaLabel(ctx) ??
          `Show ${ctx.comment ? "comment @" : ctx.selectionKey?.startsWith("file:") ? "file " : "selection "}${ctx.label}`,
      })}
      data-attachment-chip={attachment ? "true" : undefined}
      {...(provider && { [provider.dataAttribute]: "true" })}
      data-unavailable={unavailable || undefined}
      data-selection-chip={ctx.comment || attachment ? undefined : "true"}
      data-comment-chip={ctx.comment ? "true" : undefined}
      data-selection-pinned={Boolean(pinned)}
      style={
        commentColor
          ? ({ "--comment-chip-color": commentColor } as CSSProperties)
          : undefined
      }
      onMouseDown={(event) => {
        if (ctx.comment) event.preventDefault();
      }}
      onClick={onActivate}
      onKeyDown={
        onActivate
          ? (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              onActivate();
            }
          : undefined
      }
      onMouseEnter={onPreview}
      onMouseLeave={onPreviewEnd}
      onFocus={onPreview}
      onBlur={onPreviewEnd}
      className={cn(
        "inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm py-0.5 pr-0.5 pl-1 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2",
        attachment
          ? "border border-border bg-transparent text-muted-foreground hover:border-muted-foreground/50 hover:bg-muted/50 hover:text-foreground focus-visible:ring-ring/50"
          : "focus-visible:ring-blue-500/50",
        attachment
          ? ""
          : ctx.comment
            ? ctx.comment.agent
              ? "bg-[#7252b5] text-white hover:bg-[#62439e]"
              : commentColor
                ? "bg-[var(--comment-chip-color)] text-white hover:bg-[color-mix(in_srgb,var(--comment-chip-color)_92%,black)]"
                : "bg-[#eab308] text-white hover:bg-[#d6a207]"
            : "bg-muted text-muted-foreground hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-blue-950/40 dark:hover:text-blue-300",
        unavailable && "opacity-70",
        className,
      )}
      title={
        tooltip !== undefined
          ? undefined
          : (ctx.comment?.text ??
            (ctx.pdf
              ? `${ctx.pdf.documentPath} · PDF p.${ctx.pdf.page}\n${ctx.selectedText}`
              : undefined) ??
            (ctx.proposedDraft ? ctx.selectedText : undefined))
      }
    >
      {attachment && <Icon aria-hidden="true" className="size-3 shrink-0" />}
      {draftLabel && (
        <span className="shrink-0 font-sans" data-proposed-draft-context="true">
          {draftLabel} ·
        </span>
      )}
      <span data-context-label="true" className="min-w-0 truncate">
        {ctx.comment ? `@${ctx.label}` : ctx.label}
        <span data-context-glow="true" aria-hidden="true">
          {ctx.comment ? `@${ctx.label}` : ctx.label}
        </span>
      </span>
      {showPin && (
        <span className="relative size-4 shrink-0">
          <PinIcon
            aria-hidden="true"
            className={cn(
              "absolute inset-0.5 size-3 transition-opacity duration-150 motion-reduce:duration-75",
              pinned ? "opacity-0" : "opacity-100",
            )}
          />
          <PinIcon
            aria-label={
              pinned
                ? ctx.comment
                  ? "Pinned comment"
                  : "Pinned selection"
                : undefined
            }
            aria-hidden={!pinned || undefined}
            className={cn(
              "absolute inset-0.5 size-3 fill-current transition-opacity duration-150 motion-reduce:duration-75",
              pinned ? "opacity-100" : "opacity-0",
            )}
          />
          {!pinned && onPin && (
            <Hint
              content={
                ctx.comment
                  ? "Keep this comment while selecting others"
                  : "Keep this selection while selecting more text"
              }
            >
              <button
                type="button"
                aria-label={ctx.comment ? "Pin comment" : "Pin selection"}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  onPin();
                }}
                className="absolute inset-0 rounded-sm transition-colors hover:bg-muted-foreground/20"
              />
            </Hint>
          )}
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label="Remove context"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          onMouseDown={(event) => {
            if (ctx.comment) event.preventDefault();
            onRemoveMouseDown?.(event);
          }}
          className="rounded-sm p-0.5 transition-colors hover:bg-muted-foreground/20"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
  const hint =
    tooltip ??
    providerTooltip ??
    (attachment && !ctx.imageDataUrl ? ctx.filePath : undefined);
  return hint !== undefined ? <Hint content={hint}>{badge}</Hint> : badge;
}
