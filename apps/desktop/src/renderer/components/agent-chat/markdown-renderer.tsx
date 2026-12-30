import type { ElementContent, Root, RootContent } from "hast";
import { Hint } from "@/components/ui/tooltip";
import { pdfSelectionLabel } from "@/lib/chat-context";
import {
  type NumberedReference,
  type ParsedReviewerReferences,
  REVIEWER_REFERENCE_EVENT,
  type ReviewerReferenceRequest,
} from "@/lib/reviewer-references";
import { getPanelWindowSession } from "@/lib/panel-window-runtime";
import { cn } from "@/lib/utils";
import { ContextBadge } from "./context-badge-list";
import {
  createContext,
  type ComponentPropsWithRef,
  type FC,
  type FocusEvent,
  type ReactNode,
  type SetStateAction,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { PlusIcon, CopyIcon, CheckIcon, ChevronRightIcon } from "lucide-react";
import "katex/dist/katex.min.css";

import { useDocumentStore } from "@/stores/document-store";
import { getAssetUrl } from "@/lib/project-files";
import { normalizeChatMath } from "./normalize-chat-math";
import { ChatImagePreview } from "./chat-image-preview";

// ─── Markdown Renderer ───

interface MarkdownRendererProps {
  content: string;
  onExternalLink?: (url: string) => void;
  className?: string;
  reviewerReferences?: ParsedReviewerReferences;
  referenceResponseKey?: string;
}

function normalizeMarkdownImagePath(src: string): string {
  const [withoutHash] = src.split("#", 1);
  const [withoutQuery] = withoutHash.split("?", 1);
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    // A literal percent sign can also be part of an unresolved filename.
  }
  return decoded.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function insertReferenceNodes(marker: string) {
  const pattern = new RegExp(`${marker}(\\d+)\uE001`, "gu");
  return (tree: Root) => {
    const replace = (nodes: RootContent[]): RootContent[] =>
      nodes.flatMap((node): RootContent[] => {
        if (node.type === "element") {
          node.children = replace(node.children) as ElementContent[];
          return [node];
        }
        if (node.type !== "text" || !node.value.includes(marker)) return [node];
        const parts: RootContent[] = [];
        let from = 0;
        for (const match of node.value.matchAll(pattern)) {
          if (match.index > from)
            parts.push({
              type: "text",
              value: node.value
                .slice(from, match.index)
                .replace(/(\p{P})[ \t]+$/u, "$1"),
            });
          parts.push({
            type: "element",
            tagName: "span",
            properties: { dataReviewerReferenceIndex: match[1] },
            children: [],
          });
          from = match.index + match[0].length;
        }
        if (from < node.value.length)
          parts.push({ type: "text", value: node.value.slice(from) });
        return parts;
      });
    tree.children = replace(tree.children);
  };
}

const ReviewerReferencesContext = createContext<{
  references: readonly NumberedReference[];
  responseKey: string;
} | null>(null);

type ReferenceLink = { key: string };
type ReferenceLinkSlot = "hovered" | "focused" | "active";
type ReferenceLinkState = { reviewId?: string } & Partial<
  Record<ReferenceLinkSlot, ReferenceLink>
>;
type SetReferenceLink = (
  slot: ReferenceLinkSlot,
  update: SetStateAction<ReferenceLink | undefined>,
) => void;
const ReferenceLinksContext = createContext<
  (ReferenceLinkState & { setLink: SetReferenceLink }) | null
>(null);

export function ReferenceLinks({
  children,
  reviewId,
}: {
  children: ReactNode;
  reviewId?: string;
}) {
  const parent = useContext(ReferenceLinksContext);
  const [links, setLinks] = useState<ReferenceLinkState>({ reviewId });
  // Reset before rendering the new review while keeping its workspace mounted.
  if (links.reviewId !== reviewId) setLinks({ reviewId });
  const setLink = useCallback<SetReferenceLink>(
    (slot, update) => {
      setLinks((current) => {
        if (current.reviewId !== reviewId) return current;
        const previous = current[slot];
        const next = typeof update === "function" ? update(previous) : update;
        return next === previous ? current : { ...current, [slot]: next };
      });
    },
    [reviewId],
  );
  if (parent) return children;
  return (
    <ReferenceLinksContext.Provider value={{ ...links, setLink }}>
      {children}
    </ReferenceLinksContext.Provider>
  );
}

function useReferenceLink(responseKey: string, reference: NumberedReference) {
  const key = `${responseKey}:${reference.number}`;
  const link = useMemo(() => ({ key }), [key]);
  const links = useContext(ReferenceLinksContext);
  const setLink = links?.setLink;
  const clear = useCallback(
    (slot: ReferenceLinkSlot) =>
      setLink?.(slot, (current) => (current === link ? undefined : current)),
    [link, setLink],
  );
  useEffect(
    () => () => {
      clear("hovered");
      clear("focused");
    },
    [clear],
  );
  return {
    marked: [links?.hovered, links?.focused, links?.active].some(
      (item) => item?.key === key,
    ),
    preview: {
      onMouseEnter: () => setLink?.("hovered", link),
      onMouseLeave: () => clear("hovered"),
      onFocus: (event: FocusEvent<HTMLElement>) => {
        if (event.target.matches(":focus-visible")) setLink?.("focused", link);
      },
      onBlur: () => clear("focused"),
    },
    activate: () => {
      const selection = { key };
      const detail: ReviewerReferenceRequest = {
        ...reference,
        reviewId: links?.reviewId,
        onMarkChange: (shown) =>
          setLink?.("active", (current) =>
            shown ? selection : current === selection ? undefined : current,
          ),
      };
      const owner = getPanelWindowSession() ? window.opener : window;
      owner.dispatchEvent(
        new CustomEvent(REVIEWER_REFERENCE_EVENT, { detail }),
      );
    },
  };
}

function referenceTone(marked: boolean) {
  return cn(
    marked
      ? "bg-[#7252b5] text-white dark:bg-[#7252b5] dark:text-white"
      : "bg-[#7252b5]/15 text-[#62439e] dark:bg-[#7252b5]/25 dark:text-violet-300",
    "hover:bg-[#62439e] hover:text-white dark:hover:bg-[#62439e] dark:hover:text-white",
  );
}

function ReferenceNumber({
  number,
  marked,
  onClick,
  ...props
}: {
  number: number;
  marked: boolean;
} & ComponentPropsWithRef<"button">) {
  const className = cn(
    "inline-block rounded px-1 align-middle font-mono font-semibold text-[0.72em] leading-[1.5] transition-colors",
    referenceTone(marked),
  );
  return onClick ? (
    <button
      type="button"
      aria-label={`Show reference ${number}`}
      data-reference-marked={marked || undefined}
      {...props}
      onClick={onClick}
      className={cn(
        className,
        "outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {number}
    </button>
  ) : (
    <span aria-hidden="true" className={className}>
      {number}
    </span>
  );
}

function ReferenceMarker({
  reference,
  responseKey,
  inline = false,
}: {
  reference: NumberedReference;
  responseKey: string;
  inline?: boolean;
}) {
  const { marked, preview, activate } = useReferenceLink(
    responseKey,
    reference,
  );
  const { file, page, quote } = reference;
  const pill = (
    <Hint
      content={
        <div>
          <div className="font-mono">
            PDF p.{page} · @{file}
          </div>
          <div className="mt-1 whitespace-pre-wrap">{quote}</div>
        </div>
      }
    >
      <ReferenceNumber
        number={reference.number}
        marked={marked}
        {...preview}
        onClick={activate}
      />
    </Hint>
  );
  // Middle alignment centers on the x-height. Shift by half the cap-height
  // difference using the surrounding font, without changing the line box.
  return inline ? (
    <span className="relative top-[calc((1ex_-_1cap)/2)] ml-0.5">{pill}</span>
  ) : (
    pill
  );
}

// Keep the Markdown component type stable when the chat rerenders during a click.
const ReferenceSpan: NonNullable<Components["span"]> = ({ node, ...props }) => {
  const context = useContext(ReviewerReferencesContext);
  const index = node?.properties.dataReviewerReferenceIndex;
  const reference =
    typeof index === "string" ? context?.references[Number(index)] : undefined;
  if (!context || !reference) return <span {...props} />;
  return (
    <ReferenceMarker
      inline
      reference={reference}
      responseKey={context.responseKey}
    />
  );
};

function ReferencePanelEntry({
  reference,
  responseKey,
}: {
  reference: NumberedReference;
  responseKey: string;
}) {
  const { marked, preview, activate } = useReferenceLink(
    responseKey,
    reference,
  );
  const { file, page, quote, number } = reference;
  return (
    <span
      data-reference-entry={number}
      data-reference-marked={marked || undefined}
      className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-1"
      {...preview}
    >
      <ReferenceNumber number={number} marked={marked} />
      <ContextBadge
        context={{
          label: pdfSelectionLabel(page, file, quote),
          filePath: file,
          selectedText: quote,
          pdf: { documentPath: file, kind: "file", page },
        }}
        tooltip={quote}
        onActivate={activate}
        className={cn("min-w-0 justify-self-start", referenceTone(marked))}
      />
    </span>
  );
}

export function ReviewerReferencePanel({
  references,
  responseKey,
}: {
  references: readonly NumberedReference[];
  responseKey: string;
}) {
  const [expanded, setExpanded] = useState(true);
  const listId = useId();
  if (!references.length) return null;

  return (
    <div role="group" aria-label="References" className="mt-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((value) => !value)}
          className="reviewer-reference-disclosure inline-flex shrink-0 items-center gap-1 rounded py-0.5 pr-1 text-muted-foreground text-xs hover:text-foreground"
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 transition-transform",
              expanded && "rotate-90",
            )}
          />
          References
        </button>
        {!expanded && (
          <div className="app-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto p-0.5 [&>button]:shrink-0">
            {references.map((reference) => (
              <ReferenceMarker
                key={reference.number}
                reference={reference}
                responseKey={responseKey}
              />
            ))}
          </div>
        )}
      </div>
      <div id={listId} hidden={!expanded} className="mt-1 space-y-1">
        {expanded &&
          references.map((reference) => (
            <ReferencePanelEntry
              key={reference.number}
              reference={reference}
              responseKey={responseKey}
            />
          ))}
      </div>
    </div>
  );
}

// Remote notes use plain GFM without chat actions, project assets or embedded media.
function remoteComponents(open: (url: string) => void): Components {
  return {
    img: ({ alt }) => <>{alt}</>,
    a({ href, children, title }) {
      if (!href || !/^https?:\/\//i.test(href) || !URL.canParse(href))
        return <>{children}</>;
      return (
        <a
          href={href}
          title={title}
          onClick={(event) => {
            event.preventDefault();
            open(href);
          }}
        >
          {children}
        </a>
      );
    },
  };
}

function RelativeChatImage({ src, alt }: { src: string; alt: string }) {
  const path = useMemo(() => normalizeMarkdownImagePath(src), [src]);
  const absolutePath = useDocumentStore(
    (state) =>
      state.files.find(
        (file) =>
          file.type === "image" &&
          file.relativePath.replace(/\\/g, "/") === path,
      )?.absolutePath,
  );
  return (
    <ChatImagePreview
      src={absolutePath ? getAssetUrl(absolutePath) : src}
      alt={alt}
      thumbnailClassName="my-2 max-h-80"
    />
  );
}

export const MarkdownRenderer: FC<MarkdownRendererProps> = memo(
  ({
    content,
    className,
    onExternalLink,
    reviewerReferences,
    referenceResponseKey = "",
  }) => {
    const markdown = (
      <ReactMarkdown
        skipHtml={!!onExternalLink}
        remarkPlugins={onExternalLink ? [remarkGfm] : [remarkGfm, remarkMath]}
        rehypePlugins={
          onExternalLink
            ? []
            : reviewerReferences?.references.length
              ? [
                  () => insertReferenceNodes(reviewerReferences.marker),
                  rehypeKatex,
                ]
              : [rehypeKatex]
        }
        className={`selectable-content ${className ?? "chat-markdown"}`}
        components={
          onExternalLink
            ? remoteComponents(onExternalLink)
            : {
                ...(reviewerReferences?.references.length && {
                  span: ReferenceSpan,
                }),
                a({ children, href, title }) {
                  return (
                    <a
                      href={href}
                      title={title}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {children}
                    </a>
                  );
                },
                pre({ children }) {
                  return <>{children}</>;
                },
                img({ src, alt }) {
                  if (!src) return null;

                  const isDirectSrc =
                    src.startsWith("data:") ||
                    src.startsWith("blob:") ||
                    src.startsWith("asset:") ||
                    src.startsWith("http://") ||
                    src.startsWith("https://");
                  if (!isDirectSrc)
                    return <RelativeChatImage src={src} alt={alt ?? ""} />;

                  return (
                    <ChatImagePreview
                      src={src}
                      alt={alt ?? ""}
                      thumbnailClassName="my-2 max-h-80"
                    />
                  );
                },
                code({ className: codeClassName, children, node, ...props }) {
                  const match = /language-(\w+)/.exec(codeClassName || "");
                  const language = match?.[1];
                  const code = String(children).replace(/\n$/, "");
                  const isBlock =
                    node?.position &&
                    node.position.start.line !== node.position.end.line;

                  if (!match && !isBlock) {
                    return (
                      <code className={codeClassName} {...props}>
                        {children}
                      </code>
                    );
                  }

                  return <CodeBlock language={language || ""} code={code} />;
                },
              }
        }
      >
        {onExternalLink ? content : normalizeChatMath(content)}
      </ReactMarkdown>
    );
    return reviewerReferences?.references.length ? (
      <ReviewerReferencesContext.Provider
        value={{
          references: reviewerReferences.references,
          responseKey: referenceResponseKey,
        }}
      >
        {markdown}
      </ReviewerReferencesContext.Provider>
    ) : (
      markdown
    );
  },
);

// ─── Code Block ───

const CodeBlock: FC<{ language: string; code: string }> = ({
  language,
  code,
}) => {
  const insertAtCursor = useDocumentStore((s) => s.insertAtCursor);
  const isLatex = language === "latex" || language === "tex";
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );

  useEffect(() => {
    if (copyState === "idle") return;
    const timer = setTimeout(() => setCopyState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [copyState]);

  const handleInsert = useCallback(() => {
    insertAtCursor(code);
  }, [insertAtCursor, code]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <div className="not-prose group relative my-2">
      <pre className="app-scrollbar overflow-x-auto rounded bg-muted p-3 text-sm">
        <code>{code}</code>
      </pre>
      <div className="absolute top-1 right-1 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        {isLatex && (
          <button
            type="button"
            onClick={handleInsert}
            className="flex items-center gap-0.5 rounded bg-primary px-1.5 py-0.5 text-primary-foreground text-xs"
          >
            <PlusIcon className="size-3" />
            Insert
          </button>
        )}
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-foreground text-xs hover:bg-muted"
          aria-live="polite"
        >
          {copyState === "copied" ? (
            <CheckIcon className="size-3" />
          ) : (
            <CopyIcon className="size-3" />
          )}
          {copyState === "copied"
            ? "Copied"
            : copyState === "failed"
              ? "Copy failed"
              : "Copy"}
        </button>
      </div>
    </div>
  );
};
