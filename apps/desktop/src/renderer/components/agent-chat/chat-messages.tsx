import { useDocumentStore } from "@/stores/document-store";
import { agentRuntimeProject } from "@/lib/agent-runtime-project";
import {
  type ParsedReviewerReferences,
  parseReviewerReferences,
} from "@/lib/reviewer-references";
import type { ReviewSource } from "@/lib/reviewer-workflow";
import { ContextBadge, type ChatContextBadge } from "./context-badge-list";
import { createPortal } from "react-dom";
import {
  PreviewSearchPanel,
  type usePreviewSearch,
} from "../workspace/preview/preview-search-panel";
import { useChatMessageSearch } from "./use-chat-message-search";
import { useLibraryPromptsExpanded } from "@/hooks/use-library-prompts-expanded";
import { RoundElapsedTime } from "./round-elapsed-time";
import { Separator } from "@/components/ui/separator";
import { chatModelSectionLabels } from "@/lib/chat-model-sections";
import { groupAntigravityModels } from "@/lib/antigravity-models";
import { useAntigravitySetupStore } from "@/stores/antigravity-setup-store";
import { providerStatusLabel } from "@/lib/agent-provider-status";
import { useSettingsStore } from "@/stores/settings-store";
import { formatRoundDuration } from "@/lib/agent-round-timing";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import {
  type FC,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  CopyIcon,
  GitForkIcon,
  LoaderCircleIcon,
  ClockIcon,
} from "lucide-react";
import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import {
  useAgentChatStore,
  readChatHistoryWindow,
  type AgentStreamMessage,
  type ContentBlock,
} from "@/stores/agent-chat-store";
import {
  MarkdownRenderer,
  ReferenceLinks,
  ReviewerReferencePanel,
} from "./markdown-renderer";
import { ChatImagePreview } from "./chat-image-preview";
import { ThinkingWidget, ToolWidget } from "./tool-widgets";
import { getPanelWindowSession } from "@/lib/panel-window-runtime";

const HISTORY_WINDOW_SIZE = 600;

type ResponseReferences = {
  parsed: ParsedReviewerReferences;
  blockOffset: number;
  showPanel: boolean;
  responseKey: string;
};

function assistantTextBlocks(content: ContentBlock[]) {
  return content.map((block) =>
    block.type === "text" ? (block.text ?? "") : "",
  );
}

function hasRenderableAssistantContent(content: ContentBlock[]) {
  return content.some(
    (block) =>
      (block.type === "text" && block.text) ||
      (block.type === "image" && block.imageDataUrl) ||
      (block.type === "thinking" && block.thinking) ||
      (block.type === "tool_use" && block.id),
  );
}

function resultMessageText(message: AgentStreamMessage) {
  return message.errors?.length ? message.errors.join("\n") : message.result;
}

function isResultError(message: AgentStreamMessage) {
  return message.is_error || message.subtype === "error";
}

function isUserPrompt(message: AgentStreamMessage) {
  const content = message.message?.content;
  return (
    message.type === "user" &&
    (!Array.isArray(content) ||
      !content.every((block) => block.type === "tool_result"))
  );
}

function assistantTextSet(messages: readonly AgentStreamMessage[]) {
  return new Set(
    messages.flatMap((message) => {
      const content = message.message?.content;
      return message.type === "assistant" && Array.isArray(content)
        ? content.flatMap((block) =>
            block.type === "text" && block.text ? [block.text.trim()] : [],
          )
        : [];
    }),
  );
}

async function readResponseEdge(
  readPage: (start: number, count: number) => Promise<AgentStreamMessage[]>,
  start: number,
  end: number,
  before: boolean,
  signal: AbortSignal,
) {
  let messages: AgentStreamMessage[] = [];
  while (start < end && !signal.aborted) {
    const from = before ? Math.max(start, end - HISTORY_WINDOW_SIZE) : start;
    const to = before ? end : Math.min(end, start + HISTORY_WINDOW_SIZE);
    const page = await readPage(from, to - from);
    if (before) {
      let prompt = page.length - 1;
      while (prompt >= 0 && !isUserPrompt(page[prompt])) prompt--;
      messages = [...page.slice(prompt + 1), ...messages];
      if (prompt !== -1) break;
      end = from;
    } else {
      const prompt = page.findIndex(isUserPrompt);
      messages = [
        ...messages,
        ...page.slice(0, prompt === -1 ? undefined : prompt),
      ];
      if (prompt !== -1) break;
      start = to;
    }
  }
  return messages;
}

function groupResponseReferences(
  chatKey: string,
  rows: readonly { message: AgentStreamMessage; messageIndex: number }[],
  streaming: boolean,
  incompleteStart: boolean,
  incompleteEnd: boolean,
) {
  const byMessage = new Map<number, ResponseReferences>();
  let response: { messageIndex: number; blocks: string[] }[] = [];
  function finishResponse(streaming: boolean, incomplete: boolean) {
    if (!response.length) return;
    const parsed = parseReviewerReferences(
      response.flatMap(({ blocks }) => blocks),
      streaming,
      incomplete ? [] : undefined,
    );
    let blockOffset = 0;
    const responseKey = `freeform:${chatKey}:${response[0].messageIndex}`;
    response.forEach(({ messageIndex, blocks }, index) => {
      byMessage.set(messageIndex, {
        parsed,
        blockOffset,
        showPanel: index === response.length - 1,
        responseKey,
      });
      blockOffset += blocks.length;
    });
    response = [];
  }

  for (const { message, messageIndex } of rows) {
    if (isUserPrompt(message)) {
      finishResponse(false, incompleteStart);
      incompleteStart = false;
    } else if (message.type === "assistant") {
      const content = message.message?.content ?? [];
      if (hasRenderableAssistantContent(content))
        response.push({ messageIndex, blocks: assistantTextBlocks(content) });
    } else if (message.type === "result" && !isResultError(message)) {
      const text = resultMessageText(message);
      if (text) response.push({ messageIndex, blocks: [text] });
    }
  }
  finishResponse(streaming, incompleteStart || incompleteEnd);
  return byMessage;
}

export interface ChatReadingPosition {
  start: number;
  anchor: number;
  offset: number;
}

const readingPositions = new Map<string, ChatReadingPosition>();
const chatPanel = getPanelWindowSession();
if (chatPanel?.kind === "chat" && chatPanel.initialScroll?.chat) {
  readingPositions.set(
    `${chatPanel.projectRoot}:${chatPanel.chatId}`,
    chatPanel.initialScroll.chat,
  );
}

export function readChatScroll(projectRoot: string | null, chatId: string) {
  return readingPositions.get(`${projectRoot}:${chatId}`);
}

// ─── Streaming Indicator (isolated to prevent re-render storms) ───

const StreamingIndicator: FC = memo(() => {
  const timing = useAgentChatStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.roundTiming,
  );
  const paused = useAgentChatStore(
    (state) =>
      state.tabs.find((tab) => tab.id === state.activeTabId)?.pauseState ===
      "paused",
  );
  const waiting = Boolean(timing?.waitingFor.length);
  const providerLabel = useAgentChatStore((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    return providerStatusLabel(tab?.providerStatus);
  });

  return (
    <div
      data-testid="round-timer"
      className="flex items-center gap-1.5 px-1 py-1.5 text-muted-foreground"
    >
      {paused || waiting ? (
        <ClockIcon className="size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <LoaderCircleIcon
          className="size-3.5 shrink-0 animate-spin text-primary"
          aria-hidden="true"
        />
      )}
      <span className="text-sm">
        {paused
          ? "Paused"
          : waiting
            ? "Waiting for you"
            : (providerLabel ?? "Working...")}
        {timing && !paused && <RoundElapsedTime timing={timing} />}
      </span>
    </div>
  );
});

// ─── Chat Messages (main component) ───

export interface ControlledChatMessage {
  groupId?: string;
  id: string;
  role: "human" | "assistant";
  text: string;
  after?: ReactNode;
  referenceSources?: readonly ReviewSource[];
  streaming?: boolean;
  contexts?: ChatContextBadge[];
  onActivateContext?: (context: ChatContextBadge) => void;
}
type ChatMessageSearch = {
  search?: ReturnType<typeof usePreviewSearch>;
  searchHost?: HTMLElement | null;
};

function useChatHistoryReveal(
  revealHistory: boolean | undefined,
  scrollerRef: { current: HTMLElement | null },
) {
  const [historyReady, setHistoryReady] = useState(false);
  const revealFrame = useRef<number | null>(null);
  const historyMeasured = useRef(false);
  const reveal = useCallback((items: unknown[]) => {
    if (!items.length || historyMeasured.current) return;
    historyMeasured.current = true;
    // Let the virtual list finish its initial measurement and scroll positioning
    // before fading actual messages, rather than an empty container.
    const revealWhenPositioned = () => {
      const list = scrollerRef.current?.querySelector<HTMLElement>(
        '[data-testid="virtuoso-item-list"]',
      );
      if (list && getComputedStyle(list).visibility !== "hidden") {
        setHistoryReady(true);
        return;
      }
      revealFrame.current = requestAnimationFrame(revealWhenPositioned);
    };
    revealFrame.current = requestAnimationFrame(revealWhenPositioned);
  }, []);
  useEffect(
    () => () => {
      if (revealFrame.current !== null)
        cancelAnimationFrame(revealFrame.current);
    },
    [],
  );
  const fadeClass =
    revealHistory === undefined
      ? ""
      : revealHistory && historyReady
        ? "animate-[chat-history-reveal_200ms_ease-out_both] motion-reduce:animate-none"
        : "opacity-0";
  return { fadeClass, reveal };
}

export function toChatStreamMessage(
  item: ControlledChatMessage,
): AgentStreamMessage {
  return {
    type: item.role === "human" ? "user" : "assistant",
    uuid: item.id,
    message: { content: [{ type: "text", text: item.text }] },
  };
}

export function ChatMessages(
  props:
    | Parameters<typeof ControlledChatMessages>[0]
    | (ChatMessageSearch & {
        revealHistory?: boolean;
        reservePromptSpace?: boolean;
      }),
) {
  return "items" in props ? (
    <ControlledChatMessages {...props} />
  ) : (
    <AuthorChatMessages {...props} />
  );
}
function ControlledChatMessages({
  items,
  reviewerReferences,
  sessionKey,
  activeGroupId,
  reservePromptSpace = false,
  footer,
  revealHistory,
}: {
  reservePromptSpace?: boolean;
  items: ControlledChatMessage[];
  reviewerReferences?: boolean;
  sessionKey: string;
  activeGroupId?: string;
  footer?: ReactNode;
  revealHistory?: boolean;
}) {
  const list = useRef<VirtuosoHandle>(null);
  const currentItems = useRef(items);
  const userScrolled = useRef(false);
  const viewport = useRef<HTMLElement | null>(null);
  const { fadeClass, reveal } = useChatHistoryReveal(
    !items.length && revealHistory ? undefined : revealHistory,
    viewport,
  );
  const followFrame = useRef<number | null>(null);
  const followTail = useCallback(() => {
    if (userScrolled.current) return;
    if (followFrame.current !== null) cancelAnimationFrame(followFrame.current);
    followFrame.current = requestAnimationFrame(() => {
      followFrame.current = null;
      if (!userScrolled.current && viewport.current)
        viewport.current.scrollTop = viewport.current.scrollHeight;
    });
  }, []);
  useLayoutEffect(followTail, [items, followTail]);
  useEffect(
    () => () => {
      if (followFrame.current !== null)
        cancelAnimationFrame(followFrame.current);
    },
    [],
  );
  const initialPosition = useMemo(
    () => ({ index: Math.max(0, items.length - 1), align: "end" as const }),
    [sessionKey],
  );
  currentItems.current = items;
  useEffect(() => {
    userScrolled.current = !!activeGroupId;
    if (!activeGroupId) return;
    const index = currentItems.current.findIndex(
      (item) => item.groupId === activeGroupId,
    );
    if (index >= 0)
      list.current?.scrollToIndex({ index, align: "start", behavior: "auto" });
  }, [activeGroupId, sessionKey]);
  const messagesView = (
    <Virtuoso
      key={sessionKey}
      ref={list}
      // The drawer's intrinsic height does not establish a percentage-height basis.
      style={{ position: "absolute", inset: 0, height: "auto" }}
      className={`app-scrollbar absolute inset-0 ${fadeClass}`}
      itemsRendered={revealHistory === undefined ? undefined : reveal}
      data={items}
      initialTopMostItemIndex={initialPosition}
      scrollerRef={(element) => {
        viewport.current = element instanceof HTMLElement ? element : null;
        followTail();
      }}
      alignToBottom
      followOutput={() => (!userScrolled.current ? "auto" : false)}
      totalListHeightChanged={followTail}
      onWheel={(event) => {
        if (event.deltaY < 0) userScrolled.current = true;
      }}
      onPointerDown={() => {
        userScrolled.current = true;
      }}
      onTouchMove={() => {
        userScrolled.current = true;
      }}
      onKeyDown={(event) => {
        if (["ArrowUp", "PageUp", "Home"].includes(event.key))
          userScrolled.current = true;
      }}
      onScroll={(event) => {
        const viewport = event.currentTarget;
        if (
          viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <
          50
        )
          userScrolled.current = false;
      }}
      atBottomThreshold={50}
      increaseViewportBy={300}
      components={{
        Footer: () => (
          <>
            {footer && (
              <div className="px-4 pb-2" data-chat-messages-footer="">
                {footer}
              </div>
            )}
            {reservePromptSpace && (
              <div
                data-prompt-scroll-clearance
                aria-hidden="true"
                className="h-9"
              />
            )}
          </>
        ),
      }}
      itemContent={(_, item) => (
        <div className="px-4" data-review-message={item.role}>
          <MessageBubble
            stateKey={`${sessionKey}:${item.id}`}
            contexts={item.contexts}
            onActivateContext={item.onActivateContext}
            toolResultMap={new Map()}
            reviewerReferences={reviewerReferences}
            referenceSources={item.referenceSources}
            streaming={item.streaming}
            message={toChatStreamMessage(item)}
          />
          {item.after}
        </div>
      )}
    />
  );
  return reviewerReferences ? (
    <ReferenceLinks key={sessionKey}>{messagesView}</ReferenceLinks>
  ) : (
    messagesView
  );
}
const AuthorChatMessages: FC<
  ChatMessageSearch & {
    revealHistory?: boolean;
    reservePromptSpace?: boolean;
  }
> = ({ revealHistory, reservePromptSpace = false, search, searchHost }) => {
  const activeTabId = useAgentChatStore((s) => s.activeTabId);
  const projectRoot = useAgentChatStore((s) => s.chatProjectRoot);
  const activeTab = useAgentChatStore((s) =>
    s.tabs.find((tab) => tab.id === s.activeTabId),
  );
  const promptsPinned = useSettingsStore((s) => s.keepMiniPromptsOpen);
  const promptsFolded = !useLibraryPromptsExpanded(activeTab, promptsPinned);
  return (
    <ChatMessagesForTab
      key={`${projectRoot}:${activeTabId}`}
      revealHistory={revealHistory}
      search={search}
      searchHost={searchHost}
      reservePromptSpace={reservePromptSpace && promptsFolded}
    />
  );
};

// Keep pending page requests and scroll observers scoped to the displayed chat.
const ChatMessagesForTab: FC<
  ChatMessageSearch & {
    revealHistory?: boolean;
    reservePromptSpace: boolean;
  }
> = ({ revealHistory, reservePromptSpace, search, searchHost }) => {
  const activeTabId = useAgentChatStore((s) => s.activeTabId);
  const conversationMessages = useAgentChatStore((s) => s.messages);
  const isStreaming = useAgentChatStore((s) => s.isStreaming);
  const reviewerReferences = useDocumentStore(
    (s) => !agentRuntimeProject(s).documentEditor,
  );
  const isPaused = useAgentChatStore(
    (s) =>
      s.tabs.find((tab) => tab.id === s.activeTabId)?.pauseState === "paused",
  );
  const isWaiting = useAgentChatStore((s) => {
    const timing = s.tabs.find((tab) => tab.id === s.activeTabId)?.roundTiming;
    return Boolean(timing && !timing.finished && timing.waitingFor.length);
  });
  const forkSessionAtMessage = useAgentChatStore((s) => s.forkSessionAtMessage);
  const projectRoot = useAgentChatStore((s) => s.chatProjectRoot);
  const positionKey = `${projectRoot}:${activeTabId}`;
  const conversationHistory = useAgentChatStore(
    (s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.history,
  );
  // Reading an older match must not replace the writable streaming suffix.
  const [viewWindow, setViewWindow] = useState<{
    start: number;
    messages: AgentStreamMessage[];
  } | null>(null);
  const conversationStart = conversationHistory?.start ?? 0;
  const conversationTotal =
    conversationHistory?.total ?? conversationMessages.length;
  const history = useMemo(
    () =>
      viewWindow
        ? { start: viewWindow.start, total: conversationTotal }
        : conversationHistory,
    [viewWindow, conversationTotal, conversationHistory],
  );
  const messages = useMemo(() => {
    if (!viewWindow) return conversationMessages;
    const end = viewWindow.start + viewWindow.messages.length;
    const liveStart = Math.max(viewWindow.start, conversationStart);
    const liveEnd = Math.min(
      viewWindow.start + HISTORY_WINDOW_SIZE,
      conversationStart + conversationMessages.length,
    );
    if (liveStart > end || liveEnd <= liveStart) return viewWindow.messages;
    return [
      ...viewWindow.messages.slice(0, liveStart - viewWindow.start),
      ...conversationMessages.slice(
        liveStart - conversationStart,
        liveEnd - conversationStart,
      ),
      ...viewWindow.messages.slice(
        Math.max(liveEnd, viewWindow.start) - viewWindow.start,
      ),
    ];
  }, [viewWindow, conversationStart, conversationMessages]);

  const loadMatch = useCallback(
    async (index: number, signal: AbortSignal) => {
      if (!projectRoot) return;
      const state = useAgentChatStore.getState();
      if (
        state.chatProjectRoot !== projectRoot ||
        state.activeTabId !== activeTabId
      )
        return;
      const tab = state.tabs.find((item) => item.id === activeTabId);
      if (!tab) return;
      const localStart = tab.history?.start ?? 0;
      if (index >= localStart && index < localStart + tab.messages.length) {
        setViewWindow(null);
        return;
      }
      const total = Math.max(
        index + 1,
        tab.history?.total ?? tab.messages.length,
      );
      const start = Math.max(
        0,
        Math.min(index - HISTORY_WINDOW_SIZE / 2, total - HISTORY_WINDOW_SIZE),
      );
      const messages = await readChatHistoryWindow(
        projectRoot,
        activeTabId,
        start,
        HISTORY_WINDOW_SIZE,
      );
      if (!signal.aborted) setViewWindow({ start, messages });
    },
    [projectRoot, activeTabId],
  );

  const listRef = useRef<VirtuosoHandle>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const { fadeClass, reveal } = useChatHistoryReveal(
    revealHistory,
    scrollerRef,
  );
  const atBottom = useRef(true);
  const userScrolled = useRef(false);
  const initialPopOutPosition = useRef(chatPanel?.initialScroll?.chat);
  const scrollDirection = useRef<"up" | "down" | "search" | null>(null);
  const previousScrollTop = useRef(0);
  useEffect(() => {
    userScrolled.current = readingPositions.has(positionKey);
    atBottom.current = !readingPositions.has(positionKey);
  }, [positionKey]);
  const loading = useRef(false);
  const pendingAnchor = useRef<{ index: number; offset: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadWindow = async (start: number, limit = HISTORY_WINDOW_SIZE) => {
    if (loading.current) return;
    loading.current = true;
    const viewport = scrollerRef.current;
    if (viewport && userScrolled.current) {
      const top = viewport.getBoundingClientRect().top;
      const anchor = [
        ...viewport.querySelectorAll<HTMLElement>("[data-message-index]"),
      ].find(
        (item) =>
          item.getBoundingClientRect().bottom > top &&
          item.getBoundingClientRect().top < top + viewport.clientHeight,
      );
      pendingAnchor.current = anchor
        ? {
            index: Number(anchor.dataset.messageIndex),
            offset: anchor.getBoundingClientRect().top - top,
          }
        : {
            index:
              scrollDirection.current === "down"
                ? (history?.start ?? 0) + messages.length - 1
                : (history?.start ?? 0),
            offset: 0,
          };
    }
    try {
      if (viewWindow && projectRoot) {
        if (start === conversationStart) setViewWindow(null);
        else {
          const messages = await readChatHistoryWindow(
            projectRoot,
            activeTabId,
            start,
            limit,
          );
          setViewWindow({ start, messages });
        }
      } else {
        await useAgentChatStore
          .getState()
          .loadHistory(activeTabId, start, limit);
      }
      setLoadError(null);
    } catch (error) {
      setLoadError(String(error));
    } finally {
      loading.current = false;
    }
  };
  useEffect(() => {
    if (
      history &&
      messages.length === 0 &&
      history.total > 0 &&
      !chatPanel?.initialScroll?.chat
    )
      void loadWindow(
        readingPositions.get(positionKey)?.start ??
          Math.max(0, history.total - HISTORY_WINDOW_SIZE),
      );
  }, [activeTabId, history, messages.length]);

  const rememberPosition = () => {
    if (!userScrolled.current) return;
    if (atBottom.current) {
      readingPositions.delete(positionKey);
      return;
    }
    const viewport = scrollerRef.current;
    if (!viewport) return;
    const top = viewport.getBoundingClientRect().top;
    const item = [
      ...viewport.querySelectorAll<HTMLElement>("[data-message-index]"),
    ].find(
      (row) =>
        row.getBoundingClientRect().bottom > top &&
        row.getBoundingClientRect().top < top + viewport.clientHeight,
    );
    if (item)
      readingPositions.set(positionKey, {
        start: history?.start ?? 0,
        anchor: Number(item.dataset.messageIndex),
        offset: item.getBoundingClientRect().top - top,
      });
  };

  // Build a map of tool_use_id → tool_result for inline display
  const toolResultMap = useMemo(() => {
    const map = new Map<string, ContentBlock>();
    for (const msg of messages) {
      if (msg.type === "user" && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content) {
          if (block.type === "tool_result" && block.tool_use_id) {
            map.set(block.tool_use_id, block);
          }
        }
      }
    }
    return map;
  }, [messages]);

  const agyModels = useAntigravitySetupStore((s) => s.models);
  const agyGroups = useMemo(
    () => groupAntigravityModels(agyModels),
    [agyModels],
  );
  // Filter displayable messages
  const displayMessages = useMemo(() => {
    const sectionLabels = chatModelSectionLabels(
      messages,
      history?.start ?? 0,
      agyGroups,
    );
    // Collect all assistant text for dedup against result
    const assistantTexts = assistantTextSet(messages);

    return messages
      .map((message, messageIndex) => ({
        message,
        messageIndex: messageIndex + (history?.start ?? 0),
        sectionLabel: sectionLabels[messageIndex],
      }))
      .filter(({ message: msg }) => {
        if (msg.type === "system" && msg.subtype === "init") return false;
        if (
          msg.type !== "user" &&
          msg.type !== "assistant" &&
          msg.type !== "result"
        )
          return false;
        if (msg.type === "user" && !isUserPrompt(msg)) return false;
        if (msg.type === "result" && msg.result) {
          if (assistantTexts.has(msg.result.trim())) return false;
        }
        return true;
      });
  }, [messages, history?.start, agyGroups]);
  const first = displayMessages[0]?.message;
  const last = displayMessages[displayMessages.length - 1]?.message;
  const start = history?.start ?? 0;
  const end = start + messages.length;
  const before =
    reviewerReferences && first && !isUserPrompt(first) ? start : 0;
  const after =
    reviewerReferences &&
    last &&
    !isUserPrompt(last) &&
    end < (history?.total ?? 0)
      ? end
      : 0;
  const total = after ? history!.total : 0;
  const [referenceEdges, setReferenceEdges] = useState<{
    before: number;
    after: number;
    older: AgentStreamMessage[];
    newer: AgentStreamMessage[];
  }>();
  // Paging can cut through an answer. Read its missing messages for numbering
  // without expanding the visible history window or moving the scroll position.
  useEffect(() => {
    if (!projectRoot || (!before && !after)) return;
    const controller = new AbortController();
    const readPage = (start: number, count: number) =>
      readChatHistoryWindow(projectRoot, activeTabId, start, count);
    void Promise.all([
      readResponseEdge(readPage, 0, before, true, controller.signal),
      readResponseEdge(readPage, after, total, false, controller.signal),
    ])
      .then(([older, newer]) => {
        if (!controller.signal.aborted)
          setReferenceEdges({ before, after, older, newer });
      })
      .catch(() => {
        if (!controller.signal.aborted) setReferenceEdges(undefined);
      });
    return () => controller.abort();
  }, [projectRoot, activeTabId, before, after, total]);
  const responseReferences = useMemo(() => {
    if (!reviewerReferences) return;
    const older =
      referenceEdges?.before === before ? referenceEdges.older : undefined;
    const newer =
      referenceEdges?.after === after ? referenceEdges.newer : undefined;
    const assistantTexts =
      newer?.length || older?.length
        ? assistantTextSet([...(older ?? []), ...messages, ...(newer ?? [])])
        : undefined;
    const isDistinct = ({ message }: { message: AgentStreamMessage }) =>
      message.type !== "result" ||
      !assistantTexts?.has(message.result?.trim() ?? "");
    return groupResponseReferences(
      positionKey,
      [
        ...(older ?? [])
          .map((message, i, all) => ({
            message,
            messageIndex: start - all.length + i,
          }))
          .filter(isDistinct),
        ...displayMessages,
        ...(newer ?? [])
          .map((message, i) => ({ message, messageIndex: end + i }))
          .filter(isDistinct),
      ],
      isStreaming && !after,
      Boolean(before && !older),
      Boolean(after && !newer),
    );
  }, [
    reviewerReferences,
    positionKey,
    messages,
    displayMessages,
    referenceEdges,
    start,
    end,
    before,
    after,
    isStreaming,
  ]);

  const beforeSearchScroll = useCallback(() => {
    userScrolled.current = true;
    scrollDirection.current = "search";
  }, []);
  const results = useChatMessageSearch({
    search,
    messages: conversationMessages,
    projectRoot,
    tabId: activeTabId,
    history: conversationHistory,
    displayedStart: history?.start ?? 0,
    displayedCount: messages.length,
    rows: displayMessages,
    loadMatch,
    listRef,
    scrollerRef,
    beforeScroll: beforeSearchScroll,
  });
  const searchBar =
    search &&
    searchHost &&
    createPortal(
      <PreviewSearchPanel
        search={search}
        {...results}
        testId="chat-search-panel"
        textOnly
      />,
      searchHost,
    );

  const initialPosition = useMemo(
    () => ({
      index: readingPositions.has(positionKey)
        ? Math.max(
            0,
            displayMessages.findIndex(
              (row) =>
                row.messageIndex === readingPositions.get(positionKey)?.anchor,
            ),
          )
        : displayMessages.length - 1,
      align: readingPositions.has(positionKey)
        ? ("start" as const)
        : ("end" as const),
      offset: -(readingPositions.get(positionKey)?.offset ?? 0),
    }),
    [activeTabId, displayMessages.length === 0],
  );
  useEffect(() => {
    const initial = chatPanel?.initialScroll;
    const position = initial?.chat;
    if (!position) return;
    if (displayMessages.some((row) => row.messageIndex === position.anchor)) {
      delete initial.chat;
      return;
    }

    // The opener may be reading an older history window outside the live suffix.
    const controller = new AbortController();
    pendingAnchor.current = { index: position.anchor, offset: position.offset };
    void loadMatch(position.anchor, controller.signal)
      .catch(() => {
        if (controller.signal.aborted) return;
        readingPositions.delete(positionKey);
        pendingAnchor.current = null;
        userScrolled.current = false;
        atBottom.current = true;
        listRef.current?.scrollToIndex({
          index: "LAST",
          align: "end",
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) delete initial.chat;
      });
    return () => controller.abort();
  }, [displayMessages, loadMatch, positionKey]);
  useLayoutEffect(() => {
    const anchor = pendingAnchor.current;
    if (!anchor) return;
    const index = displayMessages.findIndex(
      (row) => row.messageIndex === anchor.index,
    );
    if (index < 0) return;
    pendingAnchor.current = null;
    listRef.current?.scrollToIndex({
      index,
      align: "start",
      offset: -anchor.offset,
      behavior: "auto",
    });
  }, [messages]);

  const observerRef = useRef<ResizeObserver | null>(null);
  const attachScroller = useCallback(
    (element: HTMLElement | Window | null) => {
      observerRef.current?.disconnect();
      scrollerRef.current = element instanceof HTMLElement ? element : null;
      const viewport = scrollerRef.current;
      if (!viewport) return;
      const keepBottom = () => {
        if (!userScrolled.current && !readingPositions.has(positionKey))
          viewport.scrollTop = viewport.scrollHeight;
      };
      const observer = new ResizeObserver(keepBottom);
      observerRef.current = observer;
      observer.observe(viewport);
      const items = viewport.querySelector(
        '[data-testid="virtuoso-item-list"]',
      );
      if (items) observer.observe(items);
      keepBottom();
    },
    [positionKey],
  );

  const withSearchBar = (messages: ReactNode) => (
    <>
      {searchBar}
      {messages}
    </>
  );

  if (loadError)
    return withSearchBar(
      <div className="p-4 text-destructive text-sm">
        Could not load chat history: {loadError}
        <button
          type="button"
          className="ml-2 underline"
          onClick={() =>
            void loadWindow(
              Math.max(0, (history?.total ?? 0) - HISTORY_WINDOW_SIZE),
            )
          }
        >
          Retry
        </button>
      </div>,
    );
  if (displayMessages.length === 0 && !isStreaming)
    return withSearchBar(
      <div className="app-scrollbar flex h-full flex-col items-center overflow-y-auto p-4">
        {history?.total ? (
          <span className="text-muted-foreground text-sm">Loading chat…</span>
        ) : null}
      </div>,
    );
  const messagesView = (
    <Virtuoso
      key={activeTabId}
      ref={listRef}
      scrollerRef={attachScroller}
      // Override Virtuoso's percentage height: Half's intrinsic drawer height
      // does not provide a definite percentage basis for this flex child.
      style={{ position: "absolute", inset: 0, height: "auto" }}
      className={`app-scrollbar absolute inset-0 overflow-y-auto ${fadeClass}`}
      itemsRendered={(items) => {
        if (revealHistory !== undefined) reveal(items);
        if (!initialPopOutPosition.current) return;
        requestAnimationFrame(() => {
          const viewport = scrollerRef.current;
          const initial = initialPopOutPosition.current;
          if (!viewport || !initial) return;
          const row = viewport
            .querySelector(`[data-message-index="${initial.anchor}"]`)
            ?.getBoundingClientRect();
          if (!row?.height) return;
          initialPopOutPosition.current = undefined;
          // A wider window can make the same message shorter.
          const offset = Math.min(
            -initial.offset,
            Math.max(0, row.height - 20),
          );
          if (offset !== -initial.offset)
            listRef.current?.scrollToIndex({
              index: displayMessages.findIndex(
                (message) => message.messageIndex === initial.anchor,
              ),
              align: "start",
              offset,
            });
        });
      }}
      data={displayMessages}
      computeItemKey={(_, row) =>
        row.message.uuid ?? `${row.message.type}-${row.messageIndex}`
      }
      initialTopMostItemIndex={initialPosition}
      onWheel={(event) => {
        initialPopOutPosition.current = undefined;
        userScrolled.current = true;
        scrollDirection.current = event.deltaY < 0 ? "up" : "down";
        if (event.deltaY < 0) atBottom.current = false;
      }}
      onScroll={(event) => {
        const viewport = event.currentTarget;
        requestAnimationFrame(rememberPosition);
        if (scrollDirection.current === "search") return;
        if (userScrolled.current && scrollDirection.current === null)
          scrollDirection.current =
            viewport.scrollTop < previousScrollTop.current ? "up" : "down";
        previousScrollTop.current = viewport.scrollTop;
        if (
          scrollDirection.current === "down" &&
          viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <
            50 &&
          (!history || history.start + messages.length === history.total)
        ) {
          userScrolled.current = false;
          atBottom.current = true;
          readingPositions.delete(positionKey);
        }
        if (!userScrolled.current || !history) return;
        if (
          scrollDirection.current !== "down" &&
          viewport.scrollTop < 50 &&
          history.start > 0
        )
          void loadWindow(Math.max(0, history.start - 200));
        else if (
          scrollDirection.current !== "up" &&
          viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <
            50 &&
          history.start + messages.length < history.total
        )
          void loadWindow(
            Math.max(
              0,
              Math.min(
                history.total - HISTORY_WINDOW_SIZE,
                history.start + 200,
              ),
            ),
          );
      }}
      onKeyDown={(event) => {
        if (
          [
            "ArrowUp",
            "PageUp",
            "Home",
            "ArrowDown",
            "PageDown",
            "End",
          ].includes(event.key)
        ) {
          userScrolled.current = true;
          scrollDirection.current = ["ArrowUp", "PageUp", "Home"].includes(
            event.key,
          )
            ? "up"
            : "down";
        }
      }}
      onTouchMove={() => {
        scrollDirection.current = null;
        userScrolled.current = true;
      }}
      onPointerDown={() => {
        scrollDirection.current = null;
        userScrolled.current = true;
      }}
      rangeChanged={() => {
        requestAnimationFrame(rememberPosition);
      }}
      alignToBottom
      increaseViewportBy={300}
      atBottomThreshold={50}
      atBottomStateChange={(value) => {
        atBottom.current =
          value &&
          (!history || history.start + messages.length === history.total);
      }}
      followOutput={() => (!userScrolled.current ? "auto" : false)}
      components={{
        Footer: () => (
          <>
            {(isStreaming || isPaused || isWaiting) && (
              <div className="px-4">
                <StreamingIndicator />
              </div>
            )}
            {reservePromptSpace && (
              <div
                data-prompt-scroll-clearance
                aria-hidden="true"
                className="h-9"
              />
            )}
          </>
        ),
      }}
      itemContent={(logicalIndex, { message, messageIndex, sectionLabel }) => {
        const index = logicalIndex;
        const nextMessage = displayMessages[index + 1]?.message;
        const hasAnswerContent =
          message.type === "result"
            ? Boolean(
                message.result &&
                  !message.is_error &&
                  message.subtype !== "error",
              )
            : message.type === "assistant"
              ? (message.message?.content ?? []).some(
                  (block) =>
                    (block.type === "text" && Boolean(block.text)) ||
                    (block.type === "image" && Boolean(block.imageDataUrl)),
                )
              : false;
        const endsAssistantResponse =
          hasAnswerContent &&
          (nextMessage?.type === "user" || nextMessage === undefined) &&
          (!isStreaming || nextMessage !== undefined);

        return (
          <div className="px-4" data-message-index={messageIndex}>
            {sectionLabel && (
              <div
                data-chat-model-divider=""
                role="separator"
                aria-label={sectionLabel}
                className="mt-2 mb-4 flex items-center gap-3 text-muted-foreground text-xs"
              >
                <Separator className="min-w-4 flex-1 data-[orientation=horizontal]:w-auto" />
                <span className="min-w-0 truncate" title={sectionLabel}>
                  {sectionLabel}
                </span>
                <Separator className="min-w-4 flex-1 data-[orientation=horizontal]:w-auto" />
              </div>
            )}
            <MessageBubble
              key={message.uuid ?? `${message.type}-${messageIndex}`}
              message={message}
              stateKey={`${positionKey}:${messageIndex}`}
              toolResultMap={toolResultMap}
              responseReferences={responseReferences?.get(messageIndex)}
              onFork={
                endsAssistantResponse
                  ? () => {
                      void forkSessionAtMessage(messageIndex).catch((error) =>
                        setLoadError(String(error)),
                      );
                    }
                  : undefined
              }
            />
          </div>
        );
      }}
    />
  );
  return withSearchBar(
    reviewerReferences ? (
      <ReferenceLinks>{messagesView}</ReferenceLinks>
    ) : (
      messagesView
    ),
  );
};

// ─── Message Bubble ───

const MessageBubble: FC<{
  stateKey: string;
  message: AgentStreamMessage;
  toolResultMap: Map<string, ContentBlock>;
  onFork?: () => void;
  reviewerReferences?: boolean;
  responseReferences?: ResponseReferences;
  referenceSources?: readonly ReviewSource[];
  streaming?: boolean;
  contexts?: ChatContextBadge[];
  onActivateContext?: (context: ChatContextBadge) => void;
}> = memo(
  ({
    message,
    toolResultMap,
    onFork,
    stateKey,
    contexts,
    onActivateContext,
    reviewerReferences,
    responseReferences,
    referenceSources,
    streaming,
  }) => {
    if (message.type === "user") {
      return (
        <UserMessage
          message={message}
          contexts={contexts}
          onActivateContext={onActivateContext}
        />
      );
    }
    if (message.type === "assistant") {
      return (
        <AssistantMessage
          message={message}
          stateKey={stateKey}
          toolResultMap={toolResultMap}
          onFork={onFork}
          reviewerReferences={reviewerReferences}
          responseReferences={responseReferences}
          referenceSources={referenceSources}
          streaming={streaming}
        />
      );
    }
    if (message.type === "result") {
      return (
        <ResultMessage
          message={message}
          onFork={onFork}
          responseReferences={responseReferences}
        />
      );
    }
    return null;
  },
);

// ─── User Message ───

const sentTimeFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const sentTimeWithoutYearFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function formatMessageDateTime(date: Date) {
  return (
    date.getFullYear() === new Date().getFullYear()
      ? sentTimeWithoutYearFormat
      : sentTimeFormat
  ).format(date);
}

const UserMessageActions: FC<{ sentAt?: number; rawText: string }> = ({
  sentAt,
  rawText,
}) => {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [copyState]);
  const date = sentAt == null ? null : new Date(sentAt);
  const hasDate = date !== null && Number.isFinite(date.getTime());
  if (!hasDate && !rawText) return null;
  const copyLabel =
    copyState === "copied"
      ? "Copied"
      : copyState === "failed"
        ? "Copy failed — try again"
        : "Copy user message";
  return (
    <div
      className="flex min-h-7 items-center justify-end gap-1 px-1 text-muted-foreground text-xs opacity-0 transition-opacity duration-150 ease-in-out group-focus-within/user-message:opacity-100 group-hover/user-message:opacity-100 motion-reduce:transition-none"
      data-testid="user-message-actions"
    >
      {hasDate && (
        <time dateTime={date.toISOString()} title="Message sent (local time)">
          {formatMessageDateTime(date)}
        </time>
      )}
      {rawText && (
        <TooltipIconButton
          type="button"
          tooltip={copyLabel}
          aria-label={copyLabel}
          side="top"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(rawText);
              setCopyState("copied");
            } catch {
              setCopyState("failed");
            }
          }}
          className="size-7 rounded-lg text-muted-foreground/70 hover:bg-muted hover:text-foreground"
        >
          {copyState === "copied" ? (
            <CheckIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <CopyIcon className="size-3.5" aria-hidden="true" />
          )}
        </TooltipIconButton>
      )}
    </div>
  );
};

const UserMessage: FC<{
  message: AgentStreamMessage;
  contexts?: ChatContextBadge[];
  onActivateContext?: (context: ChatContextBadge) => void;
}> = ({ message, contexts, onActivateContext }) => {
  const rawContent = message.message?.content;
  const textContent = Array.isArray(rawContent)
    ? rawContent
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n")
    : typeof rawContent === "string"
      ? rawContent
      : "";
  const imageBlocks = Array.isArray(rawContent)
    ? rawContent.filter(
        (b): b is ContentBlock & { imageDataUrl: string } =>
          b.type === "image" && Boolean(b.imageDataUrl),
      )
    : [];

  if (!textContent && imageBlocks.length === 0) return null;

  // Parse leading @file:line:col or ~@file:line context reference
  const contextMatch = textContent.match(/^(~?@[^\n]+)\n([\s\S]*)$/);
  const contextLabel = contextMatch?.[1] ?? null;
  const bodyText = contextMatch ? contextMatch[2] : textContent;

  // Parse error block patterns for styled rendering:
  // Lint single: "[Lint error in FILE:LINE]\n[Error: MSG]\n\nPrompt"
  // Lint multi:  "[Lint errors in FILE]\n- FILE:LINE — MSG\n...\n\nPrompt"
  // Compile:     "[Compilation errors]\n- error1\n- error2\n...\n\nPrompt"
  const lintSingleMatch = bodyText.match(
    /^\[Lint error in ([^\]]+)\]\n\[Error: ([^\]]+)\]\n\n([\s\S]*)$/,
  );
  const lintMultiMatch = bodyText.match(
    /^\[Lint errors in ([^\]]+)\]\n((?:- .+\n?)+)\n([\s\S]*)$/,
  );
  const compileErrorMatch = bodyText.match(
    /^\[Compilation errors\]\n((?:- .+\n?)+)\n([\s\S]*)$/,
  );

  // Shared error block renderer
  const renderErrorBlock = (
    title: string,
    errors: { message: string; location?: string }[],
    prompt: string,
  ) => (
    <div className="flex w-full flex-col items-end py-1.5">
      <div className="group/user-message flex max-w-[85%] flex-col items-end">
        <div
          data-chat-search-text
          className="rounded-xl bg-muted px-3 py-2 text-foreground text-sm"
        >
          <div className="mb-2 rounded-lg border border-red-500/20 bg-red-500/10 px-2.5 py-2">
            <div className="mb-1.5 font-medium text-red-400 text-xs">
              {title}
            </div>
            <div className="space-y-1">
              {errors.map((e, i) => (
                <div key={i} className="flex items-start gap-1.5">
                  <AlertCircleIcon className="mt-0.5 size-3 shrink-0 text-red-400/70" />
                  <span className="flex-1 text-foreground/80 text-xs">
                    {e.message}
                  </span>
                  {e.location && (
                    <span className="shrink-0 font-mono text-muted-foreground text-xs">
                      {e.location}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
          <span className="text-muted-foreground">{prompt}</span>
        </div>
        <UserMessageActions sentAt={message.sentAt} rawText={textContent} />
      </div>
    </div>
  );

  if (lintSingleMatch) {
    const [, location, errorMsg, prompt] = lintSingleMatch;
    return renderErrorBlock(
      `Lint Error`,
      [{ message: errorMsg, location }],
      prompt,
    );
  }

  if (lintMultiMatch) {
    const [, fileName, errorLines, prompt] = lintMultiMatch;
    const errors = errorLines
      .trim()
      .split("\n")
      .map((line) => {
        const m = line.match(/^- (.+?):(\d+) — (.+)$/);
        return m
          ? { message: m[3], location: `${m[1]}:${m[2]}` }
          : { message: line.replace(/^- /, "") };
      });
    return renderErrorBlock(`Lint Errors — ${fileName}`, errors, prompt);
  }

  if (compileErrorMatch) {
    const [, errorLines, prompt] = compileErrorMatch;
    const errors = errorLines
      .trim()
      .split("\n")
      .map((line) => ({
        message: line.replace(/^- /, ""),
      }));
    return renderErrorBlock(
      `Compilation ${errors.length === 1 ? "Error" : "Errors"}`,
      errors,
      prompt,
    );
  }

  return (
    <div className="flex w-full flex-col items-end py-1.5">
      <div className="group/user-message flex max-w-[85%] flex-col items-end">
        <div className="rounded-xl bg-muted px-3 py-1.5 text-foreground text-sm">
          {imageBlocks.length > 0 && (
            <div className="mb-2 flex flex-wrap justify-end gap-2">
              {imageBlocks.map((block, index) => (
                <ChatImagePreview
                  key={`${block.imageDataUrl}-${index}`}
                  src={block.imageDataUrl}
                  alt={block.alt ?? "Attached image"}
                  sourcePath={block.imageFilePath}
                  thumbnailClassName="max-h-48"
                />
              ))}
            </div>
          )}
          {!!contexts?.length && (
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              {contexts.map((context, index) => (
                <ContextBadge
                  key={`${context.selectionKey ?? context.label}:${index}`}
                  context={context}
                  onActivate={
                    onActivateContext && (() => onActivateContext(context))
                  }
                />
              ))}
            </div>
          )}
          {contextLabel && (
            <span className="mb-1 inline-flex items-center rounded-md bg-background/60 px-1.5 py-0.5 font-mono text-muted-foreground text-xs">
              {contextLabel}
            </span>
          )}
          {contextLabel && bodyText && <br />}
          <MarkdownRenderer
            content={bodyText}
            className="chat-markdown [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
          />
        </div>
        <UserMessageActions sentAt={message.sentAt} rawText={textContent} />
      </div>
    </div>
  );
};

// ─── Assistant Message ───

const AssistantMessage: FC<{
  stateKey: string;
  message: AgentStreamMessage;
  toolResultMap: Map<string, ContentBlock>;
  onFork?: () => void;
  reviewerReferences?: boolean;
  responseReferences?: ResponseReferences;
  referenceSources?: readonly ReviewSource[];
  streaming?: boolean;
}> = ({
  message,
  toolResultMap,
  onFork,
  stateKey,
  reviewerReferences,
  responseReferences,
  referenceSources,
  streaming,
}) => {
  const content = message.message?.content;
  if (!Array.isArray(content) || !hasRenderableAssistantContent(content))
    return null;

  const parsed =
    responseReferences?.parsed ??
    (reviewerReferences
      ? parseReviewerReferences(
          assistantTextBlocks(content),
          Boolean(streaming),
          referenceSources,
        )
      : undefined);
  const blockOffset = responseReferences?.blockOffset ?? 0;
  const referenceResponseKey =
    responseReferences?.responseKey ?? `guided:${stateKey}`;

  return (
    <div className="w-full py-1.5">
      <div className="px-1 text-foreground text-sm leading-relaxed">
        {content.map((block, idx) => {
          if (block.type === "thinking" && block.thinking) {
            return (
              <ThinkingWidget
                key={idx}
                stateKey={`${stateKey}:${idx}`}
                thinking={block.thinking}
                signature={block.signature}
              />
            );
          }
          if (block.type === "text" && block.text) {
            return (
              <MarkdownRenderer
                key={idx}
                content={parsed?.text[blockOffset + idx] ?? block.text}
                reviewerReferences={parsed}
                referenceResponseKey={referenceResponseKey}
                className="chat-markdown"
              />
            );
          }
          if (block.type === "image" && block.imageDataUrl) {
            return (
              <ChatImagePreview
                key={idx}
                src={block.imageDataUrl}
                alt={block.alt ?? "Generated image"}
                sourcePath={block.imageFilePath}
                thumbnailClassName="my-2 max-h-80"
              />
            );
          }
          if (block.type === "tool_use" && block.id) {
            const result = toolResultMap.get(block.id);
            return (
              <ToolWidget
                key={idx}
                stateKey={`${stateKey}:${idx}`}
                toolUse={block}
                toolResult={result}
              />
            );
          }
          return null;
        })}
        {parsed && (responseReferences?.showPanel ?? true) && (
          <ReviewerReferencePanel
            key={referenceResponseKey}
            references={parsed.uniqueReferences}
            responseKey={referenceResponseKey}
          />
        )}
      </div>
      <ResponseActions
        onFork={onFork}
        durationMs={message.roundDurationMs}
        completedAt={message.roundCompletedAt}
        rawText={content
          .filter((block) => block.type === "text")
          .map((block) => block.text ?? "")
          .join("\n\n")}
      />
    </div>
  );
};

// ─── Result Message ───

const ResultMessage: FC<{
  message: AgentStreamMessage;
  onFork?: () => void;
  responseReferences?: ResponseReferences;
}> = ({ message, onFork, responseReferences }) => {
  const isError = isResultError(message);
  const resultText = resultMessageText(message);

  if (!resultText) return null;
  const parsed = responseReferences?.parsed;
  const blockOffset = responseReferences?.blockOffset ?? 0;

  return (
    <div className="w-full py-1.5">
      <div className="px-1 text-foreground text-sm leading-relaxed">
        {isError ? (
          <div
            data-chat-search-text
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive text-sm"
          >
            {resultText}
          </div>
        ) : (
          <MarkdownRenderer
            content={parsed?.text[blockOffset] ?? resultText}
            reviewerReferences={parsed}
            referenceResponseKey={responseReferences?.responseKey}
            className="chat-markdown"
          />
        )}
        {responseReferences?.showPanel && (
          <ReviewerReferencePanel
            key={responseReferences.responseKey}
            references={responseReferences.parsed.uniqueReferences}
            responseKey={responseReferences.responseKey}
          />
        )}
      </div>
      {message.cost_usd != null && (
        <div className="mt-1 px-1 text-right text-muted-foreground text-xs">
          Cost: ${message.cost_usd.toFixed(4)}
        </div>
      )}
      <ResponseActions
        onFork={onFork}
        rawText={resultText}
        durationMs={message.roundDurationMs}
        completedAt={message.roundCompletedAt}
      />
    </div>
  );
};

const ResponseActions: FC<{
  onFork?: () => void;
  rawText: string;
  durationMs?: number;
  completedAt?: number;
}> = ({ onFork, rawText, durationMs, completedAt }) => {
  const showCompletionTime = useSettingsStore(
    (state) => state.showAnswerCompletionTime,
  );
  const toggleAnswerTimeDisplay = useSettingsStore(
    (state) => state.toggleAnswerTimeDisplay,
  );
  const completionDate = completedAt == null ? null : new Date(completedAt);
  const hasCompletionTime =
    completionDate !== null && Number.isFinite(completionDate.getTime());
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyState]);
  if (!onFork) return null;
  const copyLabel =
    copyState === "copied"
      ? "Copied"
      : copyState === "failed"
        ? "Copy failed — try again"
        : "Copy raw response";

  return (
    <div className="flex items-center px-0.5 pt-0.5">
      {rawText && (
        <TooltipIconButton
          type="button"
          tooltip={copyLabel}
          aria-label={copyLabel}
          side="top"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(rawText);
              setCopyState("copied");
            } catch {
              setCopyState("failed");
            }
          }}
          className="size-7 rounded-lg text-muted-foreground/70 hover:bg-muted hover:text-foreground"
        >
          {copyState === "copied" ? (
            <CheckIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <CopyIcon className="size-3.5" aria-hidden="true" />
          )}
        </TooltipIconButton>
      )}
      <TooltipIconButton
        type="button"
        tooltip="Fork from this response"
        side="top"
        aria-label="Fork from this response"
        data-testid="fork-response-action"
        onClick={onFork}
        className="size-7 rounded-lg text-muted-foreground/70 hover:bg-muted hover:text-foreground"
      >
        <GitForkIcon className="size-3.5" aria-hidden="true" />
      </TooltipIconButton>
      {durationMs != null && (
        <button
          type="button"
          className="ml-1 min-h-7 rounded px-1 text-muted-foreground text-xs hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
          title={
            hasCompletionTime
              ? showCompletionTime
                ? "Show active working time"
                : "Show stop date and time (local time)"
              : "Active working time; stop date was not recorded"
          }
          data-testid="round-duration"
          disabled={!hasCompletionTime}
          aria-pressed={showCompletionTime}
          onClick={toggleAnswerTimeDisplay}
        >
          {showCompletionTime && hasCompletionTime ? (
            <time dateTime={completionDate.toISOString()}>
              {formatMessageDateTime(completionDate)}
            </time>
          ) : (
            `Worked for: ${formatRoundDuration(durationMs)}`
          )}
        </button>
      )}
    </div>
  );
};
