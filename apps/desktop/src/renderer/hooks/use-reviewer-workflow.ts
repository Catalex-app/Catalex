import type { ReviewerAgentSelection } from "./use-reviewer-agent-selection";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MarkdownSelection } from "@/components/workspace/editor/markdown-editor";
import type { PdfTextSelection } from "@/components/workspace/preview/pdf-viewer";
import {
  pdfSelectionKey,
  pdfSelectionLabel,
  type ChatContextBadge,
} from "@/lib/chat-context";
import { invoke } from "@/lib/desktop/core";
import { useSettingsStore } from "@/stores/settings-store";
import { listen } from "@/lib/desktop/event";
import {
  attachReviewerPaper,
  selectReviewerStageChat,
} from "@/lib/reviewer-agent-runtime";
import { SHARED_SESSION_SAVED_EVENT } from "@/lib/workspace-events";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import {
  loadReviewWorkflow,
  updateReviewWorkflow,
  registerReviewerWorkflowFlush,
  isResolvedPoint,
  isListedPoint,
  isTextStage,
  REVIEW_STEPS,
  type ReviewAction,
  type ReviewDimension,
  type ReviewPoint,
  type ReviewScore,
  type ReviewStep,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";

type Operation = "critique" | "discuss";
export type ReviewerContext =
  | { kind: "reviewText"; label: string; file?: ReviewStep }
  | ({
      kind: "reviewSelection";
      label: string;
      file?: ReviewStep;
    } & Omit<MarkdownSelection, "clear">)
  | {
      kind: "paperSelection";
      label: string;
      file: string;
      page: number;
      text: string;
    };

type PaperSelectionSource = Partial<
  Pick<PdfTextSelection, "source" | "regions" | "clear">
>;

interface ComposerContext {
  badge: ChatContextBadge;
  request: ReviewerContext;
  paperY?: number;
  paper?: PaperSelectionSource;
}

function stageTextContext(step: ReviewStep): ReviewerContext {
  const label = REVIEW_STEPS.find((item) => item.id === step)?.label ?? step;
  return { kind: "reviewText", label: `@${label}`, file: step };
}

export function reviewContextBadge(
  context: ReviewerContext,
  stage?: ReviewStep,
): ChatContextBadge {
  const { label, kind } = context;
  const file = context.file ?? stage ?? "";
  const text = kind === "reviewText" ? "" : context.text;
  const pdf =
    kind === "paperSelection"
      ? { documentPath: file, kind: "file" as const, page: context.page }
      : undefined;
  return {
    label,
    filePath: file,
    selectedText: text,
    pdf,
    selectionKey: pdf
      ? pdfSelectionKey(pdf, 0, 0, text)
      : kind === "reviewSelection"
        ? `review:${file}:${context.from}:${context.to}:${text}`
        : `file:review:${file}`,
  };
}

function selectionLineAndColumn(documentText: string, offset: number) {
  const lines = documentText.slice(0, offset).split("\n");
  return `${lines.length}:${lines[lines.length - 1].length + 1}`;
}

interface PointDraft {
  step: ReviewStep;
  pointId: string | null;
  text: string;
  dirty: boolean;
  generation: number;
}
interface AgentReply {
  workflow: ReviewWorkflow | null;
}
const emptyDraft: PointDraft = {
  step: "summary",
  pointId: null,
  text: "",
  dirty: false,
  generation: 0,
};

export function useReviewerWorkflow(
  reviewId: string,
  projectRoot?: string,
  mainPdf?: string | null,
  files?: readonly string[],
  guided = true,
  onRevealPaper?: (file: string, page: number, y?: number) => void,
) {
  const [workflow, setWorkflow] = useState<ReviewWorkflow | null>(null);
  const current = useRef<ReviewWorkflow | null>(null);
  const summaryView = workflow?.summary.view ?? "writing";
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!mainPdf);
  const [saving, setSaving] = useState(0);
  const [acting, setActing] = useState(0);
  const actions = useRef<Promise<unknown>>(Promise.resolve());
  const closing = useRef(false);
  const [draft, setDraftState] = useState<PointDraft>(emptyDraft);
  const [documentKey, setDocumentKey] = useState(() => crypto.randomUUID());
  const draftRef = useRef(draft);
  const [discussionText, setDiscussionText] = useState("");
  const discussionDraft = useRef<{
    pointId: string | null;
    conversationId?: string;
    step?: ReviewStep;
    text: string;
    dirty: boolean;
  }>({ pointId: null, text: "", dirty: false });
  const [reviewSelection, setReviewSelection] =
    useState<MarkdownSelection | null>(null);
  const [paperSelection, setPaperSelection] = useState<ComposerContext | null>(
    null,
  );
  const [pinnedContexts, setPinnedContexts] = useState<ComposerContext[]>([]);
  const [previewKey, setPreviewKey] = useState<string>();
  const [stageTextRemoved, setStageTextRemoved] = useState(false);
  const paperPositions = useRef(new Map<string, Array<number | undefined>>());
  const paperBadges = useRef(new Map<string, ComposerContext>());
  const [running, setRunning] = useState<{
    requestId: string;
    operation: Operation;
    step?: ReviewStep;
    omitSelections: boolean;
    task?: string;
    contexts?: ReviewerContext[];
  } | null>(null);
  const runningRef = useRef(running);
  const [acceptedRequestId, setAcceptedRequestId] = useState<string>();
  const runningWork = useRef<Promise<void> | null>(null);
  const canceledRequests = useRef(new Set<string>());
  const [stream, setStream] = useState("");
  const scoresRef = useRef<{ value: ReviewScore[]; dirty: boolean }>({
    value: [],
    dirty: false,
  });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pointSave = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);

  const setDraft = useCallback((next: PointDraft) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const apply = useCallback(
    (next: ReviewWorkflow) => {
      if (!mounted.current || next.reviewId !== reviewId) return;
      if (current.current && current.current.revision > next.revision) return;
      current.current = next;
      const { dirty, value } = scoresRef.current;
      if (!dirty) scoresRef.current.value = next.assessment;
      setWorkflow(
        dirty ? { ...next, assessment: value, assessmentDone: false } : next,
      );
    },
    [reviewId],
  );
  const selectConversationDraft = useCallback((next: ReviewWorkflow) => {
    const data = isTextStage(next.viewingStep)
      ? next.steps.find((step) => step.id === next.viewingStep)
      : undefined;
    const conversation = data?.conversations?.find(
      (item) => item.id === data.selectedConversationId,
    );
    const point = data?.points.find((item) => item.id === next.viewingPointId);
    const text = conversation?.draft ?? point?.discussionDraft ?? "";
    discussionDraft.current = {
      pointId: point?.id ?? null,
      conversationId: conversation?.id,
      step: next.viewingStep,
      text,
      dirty: false,
    };
    setDiscussionText(text);
  }, []);
  useEffect(() => {
    if (workflow?.viewingStep !== "trace") return;
    const refresh = (event: Event) => {
      const { projectRoot } = (event as CustomEvent<{ projectRoot: string }>)
        .detail;
      if (projectRoot === useAgentChatStore.getState().chatProjectRoot)
        void loadReviewWorkflow(reviewId)
          .then(apply)
          .catch(() => {});
    };
    window.addEventListener(SHARED_SESSION_SAVED_EVENT, refresh);
    return () =>
      window.removeEventListener(SHARED_SESSION_SAVED_EVENT, refresh);
  }, [apply, reviewId, workflow?.viewingStep]);
  const selectDraft = useCallback(
    (next: ReviewWorkflow) => {
      const point = next.steps
        .find((step) => step.id === next.viewingStep)
        ?.points.find((point) => point.id === next.viewingPointId);
      setDocumentKey(crypto.randomUUID());
      setDraft({
        step: next.viewingStep,
        pointId: point?.id ?? null,
        text: point?.originalText ?? "",
        dirty: false,
        generation: draftRef.current.generation + 1,
      });
      selectConversationDraft(next);
    },
    [setDraft, selectConversationDraft],
  );

  const reload = useCallback(async () => {
    if (!reviewId || !mounted.current)
      throw new Error("The active review round has changed.");
    setLoading(true);
    setError(null);
    try {
      const next = await loadReviewWorkflow(reviewId);
      if (!mounted.current || next.reviewId !== reviewId)
        throw new Error("The active review round has changed.");
      apply(next);
      if (!draftRef.current.dirty && !discussionDraft.current.dirty)
        selectDraft(next);
      return next;
    } catch (error) {
      if (mounted.current) setError(String(error));
      throw error;
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [apply, reviewId, selectDraft]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (mainPdf) void reload().catch(() => {});
  }, [mainPdf, reload]);

  const mutate = useCallback(
    (action: ReviewAction) => {
      setSaving((value) => value + 1);
      const work = queue.current
        .catch(() => {})
        .then(async () => {
          const state = current.current;
          if (!mounted.current)
            throw new Error("The active review round has changed.");
          if (!state) throw new Error("The review is not loaded.");
          try {
            const next = await updateReviewWorkflow(
              state.revision,
              action,
              reviewId,
            );
            if (!mounted.current || next.reviewId !== reviewId)
              throw new Error("The active review round has changed.");
            apply(next);
            setError(null);
            return next;
          } catch (error) {
            // Keep local edits intact when another turn wins the revision check.
            if (!mounted.current) throw error;
            await loadReviewWorkflow(reviewId)
              .then(apply)
              .catch(() => {});
            setError(String(error));
            throw error;
          }
        })
        .finally(() => setSaving((value) => value - 1));
      queue.current = work;
      return work;
    },
    [apply, reviewId],
  );

  const flushPoint = useCallback(async () => {
    if (pointSave.current) await pointSave.current;
    const save = async () => {
      while (draftRef.current.dirty) {
        const snapshot = draftRef.current;
        if (!snapshot.text.trim() && !snapshot.pointId) {
          setDraft({ ...snapshot, dirty: false });
          return;
        }
        const next = await mutate(
          snapshot.pointId
            ? {
                type: "editPoint",
                pointId: snapshot.pointId,
                text: snapshot.text,
              }
            : { type: "addPoint", step: snapshot.step, text: snapshot.text },
        );
        const latest = draftRef.current;
        if (
          latest.step === snapshot.step &&
          latest.pointId === snapshot.pointId
        ) {
          setDraft({
            ...latest,
            pointId: snapshot.text.trim()
              ? (snapshot.pointId ?? next.viewingPointId)
              : null,
            dirty: latest.generation !== snapshot.generation,
          });
        }
      }
    };
    const work = save();
    pointSave.current = work;
    try {
      await work;
    } finally {
      if (pointSave.current === work) pointSave.current = null;
    }
  }, [mutate, setDraft]);

  const flushExtras = useCallback(async () => {
    if (
      discussionDraft.current.dirty &&
      (discussionDraft.current.conversationId ||
        discussionDraft.current.pointId)
    ) {
      const snapshot = discussionDraft.current;
      await mutate(
        snapshot.conversationId && snapshot.step
          ? {
              type: "setConversationDraft",
              step: snapshot.step,
              conversationId: snapshot.conversationId,
              text: snapshot.text,
            }
          : {
              type: "setDiscussionDraft",
              pointId: snapshot.pointId!,
              text: snapshot.text,
            },
      );
      if (discussionDraft.current === snapshot)
        discussionDraft.current.dirty = false;
    }
    if (scoresRef.current.dirty) {
      const snapshot = scoresRef.current.value;
      await mutate({ type: "setAssessment", scores: snapshot });
      if (scoresRef.current.value === snapshot) scoresRef.current.dirty = false;
    }
  }, [mutate]);

  const flush = useCallback(async () => {
    await flushPoint();
    await flushExtras();
    await queue.current.catch(() => {});
  }, [flushExtras, flushPoint]);
  const cancel = useCallback(async () => {
    const request = runningRef.current;
    if (request) {
      canceledRequests.current.add(request.requestId);
      await invoke("reviewer_agent_cancel", {
        requestId: request.requestId,
        expectedReviewId: reviewId,
      });
    }
    await runningWork.current;
  }, [reviewId]);
  const flushForSwitch = useCallback(async () => {
    closing.current = true;
    await cancel();
    await actions.current.catch(() => {});
    await flush();
  }, [cancel, flush]);
  useEffect(
    () =>
      registerReviewerWorkflowFlush(async () => {
        try {
          await flushForSwitch();
        } finally {
          closing.current = false;
        }
      }),
    [flushForSwitch],
  );
  useEffect(() => {
    if (!draft.dirty) return;
    const timer = setTimeout(
      () => void flushPoint().catch((error) => setError(String(error))),
      600,
    );
    return () => clearTimeout(timer);
  }, [draft, flushPoint]);
  useEffect(() => {
    if (!discussionDraft.current.dirty) return;
    const timer = setTimeout(
      () => void flushExtras().catch((error) => setError(String(error))),
      600,
    );
    return () => clearTimeout(timer);
  }, [discussionText, flushExtras]);

  useEffect(() => {
    if (!scoresRef.current.dirty) return;
    const timer = setTimeout(
      () => void flushExtras().catch((error) => setError(String(error))),
      600,
    );
    return () => clearTimeout(timer);
  }, [workflow?.assessment, flushExtras]);

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<{ requestId: string; delta: string }>(
      "reviewer-agent-output",
      ({ payload }) => {
        if (runningRef.current?.requestId === payload.requestId)
          setStream((value) => value + payload.delta);
      },
    ).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<{
      requestId: string;
      task: string;
      contexts?: ReviewerContext[];
    }>("reviewer-agent-request", ({ payload }) => {
      if (runningRef.current?.requestId === payload.requestId) {
        setAcceptedRequestId(payload.requestId);
        setRunning((value) => (value ? { ...value, ...payload } : value));
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  const navigate = async (step: ReviewStep, chatId?: string | null) => {
    if (step === "freeDiscussion" && current.current?.viewingStep === step) {
      selectReviewerStageChat(step, chatId);
      return;
    }
    await flush();
    selectDraft(await mutate({ type: "view", step }));
    if (step === "freeDiscussion") selectReviewerStageChat(step, chatId);
  };
  const changeConversation = async (conversationId: string | null) => {
    if (runningRef.current)
      throw new Error(
        conversationId === null
          ? "Wait for the current response before starting a chat."
          : "Wait for the current response before switching chats.",
      );
    await flush();
    const step = current.current!.viewingStep;
    if (!isTextStage(step)) return;
    const next = await mutate(
      conversationId === null
        ? { type: "newConversation", step, openStage: false }
        : {
            type: "selectConversation",
            step,
            conversationId,
            openStage: false,
          },
    );
    selectConversationDraft(next);
  };
  const navigateSummary = async (view: "writing" | "discussion") => {
    await flush();
    const sameStage = current.current?.viewingStep === "summary";
    const next = await mutate({ type: "viewSummary", view });
    if (!sameStage) selectDraft(next);
  };
  const resolve = async (
    resolution: "accepted" | "keptOriginal" | "skipped",
    finalText?: string,
  ) => {
    const snapshot = draftRef.current;
    await flushPoint();
    const pointId = draftRef.current.pointId;
    if (!pointId) throw new Error("Save your text first.");
    const saved = current.current?.steps
      .flatMap((s) => s.points)
      .find((p) => p.id === pointId);
    if (resolution === "keptOriginal" && saved?.proposedBy === "human")
      await mutate({ type: "submitPoint", pointId });
    const next = await mutate({
      type: "resolvePoint",
      pointId,
      resolution,
      finalText,
    });
    if (snapshot.step === "summary") {
      const point = next.steps
        .find(({ id }) => id === "summary")
        ?.points.find((point) => point.id === pointId);
      if (point?.finalText)
        setDraft({ ...draftRef.current, text: point.finalText, dirty: false });
    }
    if (resolution === "skipped") selectDraft(next);
  };

  const setStageDone = async (step: ReviewStep | undefined, done: boolean) => {
    if (current.current?.viewingStep !== step) return;
    if (step === "assessment") {
      await flush();
      await mutate({ type: "setAssessmentDone", done });
      return;
    }
    await flushPoint();
    const pointId = draftRef.current.pointId;
    if (!pointId) return;
    const point = current.current?.steps
      .find((data) => data.id === step)
      ?.points.find(({ id }) => id === pointId);
    if (point?.proposedText && !isResolvedPoint(point)) return;
    await mutate({ type: "setStageDone", pointId, done });
  };

  const startAgent = async (
    operation: Operation,
    selection: ReviewerAgentSelection,
    {
      promptText,
      requestKind,
      presetId,
      omitSelections = false,
    }: {
      promptText?: string;
      requestKind?: string;
      presetId?: string;
      omitSelections?: boolean;
    } = {},
  ) => {
    const step = current.current?.viewingStep;
    if (
      closing.current ||
      runningRef.current ||
      !projectRoot ||
      !mainPdf ||
      !step ||
      !isTextStage(step)
    )
      return;
    const requestId = crypto.randomUUID();
    const request = {
      requestId,
      operation,
      step,
      omitSelections,
    };
    runningRef.current = request;
    setRunning(request);
    setStream("");
    setError(null);
    const work = (async () => {
      try {
        await flush();
        if (closing.current) return;
        let state = current.current!;
        if (!isTextStage(state.viewingStep)) return;
        let stage = state.steps.find((step) => step.id === state.viewingStep)!;
        if (!stage.selectedConversationId) {
          state = await mutate({
            type: "newConversation",
            step: state.viewingStep,
          });
          stage = state.steps.find((step) => step.id === state.viewingStep)!;
        }
        const conversationId = stage.selectedConversationId!;
        const requiresText =
          operation === "critique" || promptText !== undefined;
        if (requiresText) {
          const point = stage.points.find(
            (point) => point.id === draftRef.current.pointId,
          );
          if (point?.finalText != null) {
            const text = point.finalText;
            state = await mutate({
              type: "editPoint",
              pointId: point.id,
              text,
            });
            setDraft({ ...draftRef.current, text, dirty: false });
          }
        }
        if (operation === "critique" && draftRef.current.pointId) {
          state = await mutate({
            type: "submitPoint",
            pointId: draftRef.current.pointId,
          });
        }
        if (
          draftRef.current.step === "summary" &&
          state.summary.phase !== "writing" &&
          state.summary.view !== "discussion"
        ) {
          state = await mutate({ type: "viewSummary", view: "discussion" });
        }
        const message = promptText ?? discussionDraft.current.text;
        const selected = state.steps
          .find((step) => step.id === state.viewingStep)
          ?.points.find((point) => point.id === draftRef.current.pointId);
        const attachText =
          requiresText || (operation === "discuss" && Boolean(stageText));
        const pointId =
          attachText &&
          selected &&
          isListedPoint(selected) &&
          !isResolvedPoint(selected)
            ? selected.id
            : undefined;
        const sendingMessage = operation === "discuss";
        if (sendingMessage && !message.trim())
          throw new Error("Enter a message first.");
        if (requiresText && !pointId)
          throw new Error(
            state.viewingStep === "summary"
              ? "Write your summary first."
              : "Write your text first.",
          );
        const attachedSelections = omitSelections ? [] : selectionContexts;
        const contexts = attachedSelections.map((context) => context.request);
        if (pointId) contexts.unshift(stageTextContext(state.viewingStep));
        if (contexts.length > 20)
          throw new Error("Too many reviewer contexts (maximum 20)");
        if (
          contexts.some(
            (context) =>
              context.kind !== "reviewText" &&
              new TextEncoder().encode(context.text).length > 20_000,
          )
        )
          throw new Error("Reviewer context text exceeds 20,000 bytes");
        const paperEvidence = await import("@/lib/reviewer-evidence");
        const paperFiles = await paperEvidence.prepareReviewFiles(
          projectRoot,
          files ?? [mainPdf],
        );
        if (closing.current || canceledRequests.current.has(requestId)) return;
        if (sendingMessage) {
          if (pointId) {
            // An assistant proposal is already in the deliberation history.
            if (selected?.proposedBy === "human")
              await mutate({ type: "submitPoint", pointId });
            state = await mutate({ type: "discuss", pointId, text: message });
          }
          if (promptText === undefined) {
            await mutate({
              type: "setConversationDraft",
              step: state.viewingStep,
              conversationId,
              text: "",
            });
            discussionDraft.current = {
              pointId: draftRef.current.pointId,
              conversationId,
              step: state.viewingStep,
              text: "",
              dirty: false,
            };
            setDiscussionText("");
          }
        }
        const point = state.steps
          .flatMap((step) => step.points)
          .find((point) => point.id === pointId);
        if (canceledRequests.current.has(requestId)) return;
        // The persisted attachment stores the page. Keep coordinates for
        // selections made in this window so a badge can also return to the line.
        if (
          attachedSelections.some((context) => context.paperY !== undefined)
        ) {
          paperPositions.current.set(requestId, [
            ...(point ? [undefined] : []),
            ...attachedSelections.map((context) => context.paperY),
          ]);
        }
        setStageTextRemoved(false);
        if (!omitSelections) {
          setReviewSelection(null);
          setPaperSelection(null);
          setPinnedContexts([]);
        }
        const reply = await invoke<AgentReply>("reviewer_agent_start", {
          requestId,
          expectedReviewId: reviewId,
          conversationId,
          ...selection,
          reviewerPrompt: useSettingsStore.getState().reviewerAgentPrompt,
          operation,
          requestKind,
          presetId,
          paperFiles,
          contexts,
          ...(point
            ? { pointId: point.id, pointRevision: point.revision }
            : { step: state.viewingStep }),
          ...(sendingMessage && !point ? { text: message } : {}),
        });
        if (reply.workflow && !canceledRequests.current.has(requestId))
          apply(reply.workflow);
      } catch (error) {
        if (mounted.current && !closing.current) {
          await reload().catch(() => {});
          setError(String(error));
        }
      } finally {
        canceledRequests.current.delete(requestId);
        runningRef.current = null;
        setRunning(null);
      }
    })();
    runningWork.current = work;
    await work;
    if (runningWork.current === work) runningWork.current = null;
  };
  const exportOutput = async (kind: "review" | "trace") => {
    await flush();
    await invoke("desktop:reviewer:export", {
      kind,
      expectedReviewId: reviewId,
    });
  };
  const configure = async (dimensions: ReviewDimension[]) => {
    await flush();
    await mutate({ type: "configureAssessment", dimensions });
  };
  const point: ReviewPoint | undefined = workflow?.steps
    .flatMap((step) => step.points)
    .find((point) => point.id === draft.pointId);

  const stage = workflow?.steps.find(
    (step) => step.id === workflow.viewingStep,
  );
  const conversations =
    stage && isTextStage(stage.id) ? (stage.conversations ?? []) : [];
  const activeConversation = conversations.find(
    (conversation) => conversation.id === stage?.selectedConversationId,
  );
  useEffect(() => {
    setStageTextRemoved(false);
    // The first prompt may create a conversation without using its selections.
    if (guided && running?.omitSelections && running.step === stage?.id) return;
    setReviewSelection(null);
    setPaperSelection(null);
    setPinnedContexts([]);
  }, [guided, workflow?.reviewId, stage?.id, activeConversation?.id]);

  const text = draft.dirty
    ? draft.text
    : ((point &&
        (isResolvedPoint(point) ? point.finalText : point.proposedText)) ??
      draft.text);
  const selectionContexts = useMemo<ComposerContext[]>(() => {
    const contexts =
      paperSelection &&
      !pinnedContexts.some(
        ({ badge }) => badge.selectionKey === paperSelection.badge.selectionKey,
      )
        ? [...pinnedContexts, paperSelection]
        : pinnedContexts;
    if (!reviewSelection?.text.trim() || !stage) return contexts;
    const { text: excerpt, from, to } = reviewSelection;
    const documentText = text.replace(/\r\n?/g, "\n");
    const label = `${stageTextContext(stage.id).label}:${selectionLineAndColumn(documentText, from)}-${selectionLineAndColumn(documentText, to)}`;
    const request: ReviewerContext = {
      kind: "reviewSelection",
      label,
      file: stage.id,
      text: excerpt,
      from,
      to,
    };
    const badge = reviewContextBadge(request);
    if (
      pinnedContexts.some(
        (context) => context.badge.selectionKey === badge.selectionKey,
      )
    )
      return contexts;
    return [...contexts, { request, badge }];
  }, [reviewSelection, paperSelection, pinnedContexts, text, stage?.id]);

  const stageText = useMemo<ComposerContext | null>(() => {
    if (
      !stage ||
      !point ||
      !isListedPoint(point) ||
      isResolvedPoint(point) ||
      !point.originalText.trim() ||
      stageTextRemoved
    )
      return null;
    const request = stageTextContext(stage.id);
    return { request, badge: reviewContextBadge(request) };
  }, [stage?.id, point, stageTextRemoved]);

  const composerContexts = useMemo(
    () => (stageText ? [stageText, ...selectionContexts] : selectionContexts),
    [stageText, selectionContexts],
  );
  const addPaperContext = useCallback(
    (
      file: string,
      selection:
        | (Pick<PdfTextSelection, "pageNumber" | "text" | "pdfX" | "pdfY"> &
            PaperSelectionSource)
        | null,
      pinned = true,
    ) => {
      if (!selection?.text.trim()) {
        if (!pinned) setPaperSelection(null);
        return;
      }
      const { pageNumber: page, text, pdfX, pdfY } = selection;
      const { source, regions, clear } = selection;
      const paper = { source, regions, clear };
      const request: ReviewerContext = {
        kind: "paperSelection",
        label: pdfSelectionLabel(page, file, text),
        file,
        page,
        text,
      };
      const badge = reviewContextBadge(request);
      badge.selectionKey = pdfSelectionKey(badge.pdf!, pdfX, pdfY, text);
      badge.selectionPinned = pinned;
      const context = { request, badge, paperY: pdfY, paper };
      const stage = current.current?.viewingStep;
      if (stage === "freeDiscussion") {
        paperBadges.current.set(badge.selectionKey, context);
        if (pinned) {
          attachReviewerPaper(stage, badge);
          return;
        }
      }
      if (!pinned) {
        setPaperSelection(context);
        return;
      }
      setPinnedContexts((current) =>
        current.some(
          (context) => context.badge.selectionKey === badge.selectionKey,
        )
          ? current
          : [...current, context],
      );
    },
    [],
  );
  const pinContext = (badge: ChatContextBadge) => {
    const context = composerContexts.find((item) => item.badge === badge);
    if (
      !context ||
      context.request.kind === "reviewText" ||
      badge.selectionPinned
    )
      return;
    setPinnedContexts((current) => [
      ...current,
      { ...context, badge: { ...badge, selectionPinned: true } },
    ]);
  };
  const removeContext = (badge: ChatContextBadge) => {
    setPreviewKey(undefined);
    if (badge === stageText?.badge) {
      setStageTextRemoved(true);
      return;
    }
    // Removing a pinned selection should also dismiss its identical live selection.
    if (
      paperSelection &&
      paperSelection.badge.selectionKey === badge.selectionKey
    ) {
      paperSelection.paper?.clear?.();
      setPaperSelection(null);
    }
    if (
      reviewSelection &&
      composerContexts.some(
        ({ badge: item, request }) =>
          item === badge &&
          request.kind === "reviewSelection" &&
          request.from === reviewSelection.from &&
          request.to === reviewSelection.to &&
          request.text === reviewSelection.text,
      )
    ) {
      reviewSelection.clear?.();
      setReviewSelection(null);
    }
    setPinnedContexts((current) =>
      current.filter((item) => item.badge !== badge),
    );
  };
  // Keep a human action's save and decision together. Otherwise a fast next
  // navigation could change the selected point while resolution awaits a save.
  const perform = <T>(operation: () => Promise<T>): Promise<T> => {
    if (closing.current || !mounted.current)
      return Promise.reject(new Error("The review round is switching."));
    setActing((value) => value + 1);
    const work = actions.current
      .catch(() => {})
      .then(operation)
      .finally(() => setActing((value) => value - 1));
    actions.current = work;
    return work;
  };

  return {
    workflow,
    conversations,
    activeConversation,
    summaryView,
    point,
    draft,
    documentKey,
    error,
    flushForSwitch,
    resumeAfterFailedSwitch: async () => {
      if (mainPdf) await reload().catch(() => {});
      closing.current = false;
    },
    loading,
    saving: saving > 0,
    acting: acting > 0,
    running,
    acceptedRequestId,
    stream,
    discussionText,
    composerContexts,
    previewContext:
      stage?.id === "freeDiscussion" && previewKey
        ? paperBadges.current.get(previewKey)
        : composerContexts.find(
            ({ badge }) => badge.selectionKey === previewKey,
          ),
    paperComposer: {
      liveContext: paperSelection?.badge ?? null,
      onRemoveLiveContext: () => {
        if (paperSelection) removeContext(paperSelection.badge);
      },
      onActivateContext: (badge: ChatContextBadge) => {
        if (badge.pdf)
          onRevealPaper?.(
            badge.filePath,
            badge.pdf.page,
            paperBadges.current.get(badge.selectionKey ?? "")?.paperY,
          );
      },
      onPreviewContext: (badge?: ChatContextBadge) =>
        setPreviewKey(badge?.selectionKey),
    },
    previewSelection: (badge?: ChatContextBadge) =>
      setPreviewKey(badge?.selectionKey),
    addPaperContext,
    setReviewSelection,
    pinContext,
    removeContext,
    revealPaperContext: (
      context: Extract<ReviewerContext, { kind: "paperSelection" }>,
      requestId?: string,
      index?: number,
    ) => {
      const y =
        requestId && index !== undefined
          ? paperPositions.current.get(requestId)?.[index]
          : composerContexts.find((item) => item.request === context)?.paperY;
      onRevealPaper?.(context.file, context.page, y);
    },
    setDiscussionText: (text: string) => {
      if (!isTextStage(draftRef.current.step)) return;
      discussionDraft.current = {
        pointId: draftRef.current.pointId,
        conversationId:
          current.current?.steps.find(
            (step) => step.id === current.current?.viewingStep,
          )?.selectedConversationId ?? undefined,
        step: current.current?.viewingStep,
        text,
        dirty: true,
      };
      setDiscussionText(text);
    },
    setError,
    reload,
    newConversation: () => perform(() => changeConversation(null)),
    selectConversation: (id: string) => perform(() => changeConversation(id)),
    navigateSummary: (view: "writing" | "discussion") =>
      perform(() => navigateSummary(view)),
    navigate: (...args: Parameters<typeof navigate>) =>
      perform(() => navigate(...args)),
    resolve: (...args: Parameters<typeof resolve>) =>
      perform(() => resolve(...args)),
    setStageDone: (done: boolean) =>
      perform(() => setStageDone(workflow?.viewingStep, done)),
    startAgent: (...args: Parameters<typeof startAgent>) =>
      perform(() => startAgent(...args)),
    cancel,
    flush,
    exportOutput: (...args: Parameters<typeof exportOutput>) =>
      perform(() => exportOutput(...args)),
    configure: (...args: Parameters<typeof configure>) =>
      perform(() => configure(...args)),
    setPointText: (text: string) =>
      setDraft({
        ...draftRef.current,
        text,
        dirty: true,
        generation: draftRef.current.generation + 1,
      }),
    setScore: (
      dimensionId: string,
      change: Partial<Omit<ReviewScore, "dimensionId">>,
    ) => {
      const scores = scoresRef.current.value;
      const previous = scores.find(
        (score) => score.dimensionId === dimensionId,
      );
      const score = {
        ...(previous ?? { dimensionId, value: null, rationale: "" }),
        ...change,
      };
      const next = previous
        ? scores.map((item) => (item === previous ? score : item))
        : [...scores, score];
      scoresRef.current = { value: next, dirty: true };
      setWorkflow(
        (state) =>
          state && { ...state, assessment: next, assessmentDone: false },
      );
    },
  };
}

export type ReviewerWorkflowController = ReturnType<typeof useReviewerWorkflow>;
