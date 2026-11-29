import type { ReviewerAgentSelection } from "./use-reviewer-agent-selection";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  loadReviewWorkflow,
  updateReviewWorkflow,
  registerReviewerWorkflowFlush,
  isResolvedPoint,
  isListedPoint,
  REVIEW_STEPS,
  type ReviewAction,
  type ReviewDimension,
  type ReviewPoint,
  type ReviewScore,
  type ReviewSource,
  type ReviewStep,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";

type Operation = "critique" | "discuss" | "suggest";
export type ReviewerContext =
  | { kind: "reviewText"; label: string; file?: ReviewStep }
  | ({
      kind: "reviewSelection";
      label: string;
      file?: ReviewStep;
    } & MarkdownSelection)
  | {
      kind: "paperSelection";
      label: string;
      file: string;
      page: number;
      text: string;
    };

interface ComposerContext {
  badge: ChatContextBadge;
  request: ReviewerContext;
  paperY?: number;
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
  sources?: ReviewSource[];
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
  projectRoot?: string,
  mainPdf?: string | null,
  files?: readonly string[],
  guided = true,
  onRevealPaper?: (file: string, page: number, y?: number) => void,
) {
  const [workflow, setWorkflow] = useState<ReviewWorkflow | null>(null);
  const current = useRef<ReviewWorkflow | null>(null);
  const summaryView = workflow?.summary.view ?? "writing";
  const [outputKind, setOutputKind] = useState<"review" | "trace">("review");
  useEffect(() => {
    if (!workflow?.reviewId) return;
    try {
      setOutputKind(
        localStorage.getItem(`catalex-review-output:${workflow.reviewId}`) ===
          "trace"
          ? "trace"
          : "review",
      );
    } catch {
      setOutputKind("review");
    }
  }, [workflow?.reviewId]);
  const [assessmentSection, setAssessmentSection] = useState("scales");
  useEffect(() => {
    if (!workflow?.reviewId) return;
    try {
      setAssessmentSection(
        localStorage.getItem(
          `catalex-assessment-section:${workflow.reviewId}`,
        ) ?? "scales",
      );
    } catch {
      setAssessmentSection("scales");
    }
  }, [workflow?.reviewId]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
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
  const [pinnedContexts, setPinnedContexts] = useState<ComposerContext[]>([]);
  const [stageTextRemoved, setStageTextRemoved] = useState(false);
  const paperPositions = useRef(new Map<string, Array<number | undefined>>());
  const [running, setRunning] = useState<{
    requestId: string;
    operation: Operation;
    task?: string;
    contexts?: ReviewerContext[];
  } | null>(null);
  const runningRef = useRef(running);
  const runningWork = useRef<Promise<void> | null>(null);
  const canceledRequests = useRef(new Set<string>());
  const [stream, setStream] = useState("");
  const [scores, setScoresState] = useState<ReviewScore[]>([]);
  const scoresRef = useRef<{ value: ReviewScore[]; dirty: boolean }>({
    value: [],
    dirty: false,
  });
  const [outputs, setOutputsState] = useState<{
    review: string;
    trace: string;
  } | null>(null);
  const outputsRef = useRef<{
    value: { review: string; trace: string } | null;
    dirty: boolean;
  }>({ value: null, dirty: false });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pointSave = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);

  const setDraft = useCallback((next: PointDraft) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const apply = useCallback((next: ReviewWorkflow) => {
    if (!mounted.current) return;
    if (
      current.current?.reviewId === next.reviewId &&
      current.current.revision > next.revision
    )
      return;
    current.current = next;
    setWorkflow(next);
    if (!scoresRef.current.dirty) {
      scoresRef.current.value = next.assessment;
      setScoresState(next.assessment);
    }
    if (!outputsRef.current.dirty) {
      const value = next.outputs
        ? { review: next.outputs.review, trace: next.outputs.trace }
        : null;
      outputsRef.current.value = value;
      setOutputsState(value);
    }
  }, []);
  const selectConversationDraft = useCallback((next: ReviewWorkflow) => {
    const data = next.steps.find((step) => step.id === next.viewingStep);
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
    setLoading(true);
    setError(null);
    try {
      const next = await loadReviewWorkflow();
      apply(next);
      if (!draftRef.current.dirty) selectDraft(next);
      return next;
    } catch (error) {
      setError(String(error));
      throw error;
    } finally {
      setLoading(false);
    }
  }, [apply, selectDraft]);

  useEffect(() => {
    mounted.current = true;
    if (mainPdf) void reload().catch(() => {});
    return () => {
      mounted.current = false;
    };
  }, [mainPdf, reload]);

  const mutate = useCallback(
    (action: ReviewAction) => {
      setSaving((value) => value + 1);
      const work = queue.current
        .catch(() => {})
        .then(async () => {
          const state = current.current;
          if (!state) throw new Error("The review is not loaded.");
          try {
            const next = await updateReviewWorkflow(state.revision, action);
            apply(next);
            setError(null);
            return next;
          } catch (error) {
            // Keep local edits intact when another turn wins the revision check.
            await loadReviewWorkflow()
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
    [apply],
  );

  const flushPoint = useCallback(async () => {
    if (pointSave.current) await pointSave.current;
    const save = async () => {
      while (draftRef.current.dirty) {
        const snapshot = draftRef.current;
        if (!snapshot.text.trim()) {
          if (snapshot.pointId)
            throw new Error(
              snapshot.step === "summary"
                ? "Your summary cannot be empty."
                : "Saved text cannot be empty. Enter text or use Discard text.",
            );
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
            pointId: snapshot.pointId ?? next.viewingPointId,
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
    if (outputsRef.current.dirty && outputsRef.current.value) {
      const snapshot = outputsRef.current.value;
      await mutate({ type: "editOutputs", ...snapshot });
      if (outputsRef.current.value === snapshot)
        outputsRef.current.dirty = false;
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
      await invoke("reviewer_agent_cancel", { requestId: request.requestId });
    }
    await runningWork.current;
  }, []);
  useEffect(
    () =>
      registerReviewerWorkflowFlush(async () => {
        closing.current = true;
        try {
          await cancel();
          await actions.current.catch(() => {});
          await flush();
        } finally {
          closing.current = false;
        }
      }),
    [cancel, flush],
  );
  useEffect(() => {
    if (!draft.dirty || !draft.text.trim()) return;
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
    if (!scoresRef.current.dirty && !outputsRef.current.dirty) return;
    const timer = setTimeout(
      () => void flushExtras().catch((error) => setError(String(error))),
      600,
    );
    return () => clearTimeout(timer);
  }, [scores, outputs, flushExtras]);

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
      if (runningRef.current?.requestId === payload.requestId)
        setRunning((value) => (value ? { ...value, ...payload } : value));
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  const navigate = async (step: ReviewStep) => {
    await flush();
    selectDraft(await mutate({ type: "view", step }));
  };
  const newConversation = async () => {
    if (runningRef.current)
      throw new Error("Wait for the current response before starting a chat.");
    await flush();
    selectConversationDraft(
      await mutate({
        type: "newConversation",
        step: current.current!.viewingStep,
      }),
    );
  };
  const selectConversation = async (conversationId: string) => {
    if (runningRef.current)
      throw new Error("Wait for the current response before switching chats.");
    await flush();
    selectConversationDraft(
      await mutate({
        type: "selectConversation",
        step: current.current!.viewingStep,
        conversationId,
      }),
    );
  };
  const navigateSummary = async (view: "writing" | "discussion") => {
    await flush();
    const sameStage = current.current?.viewingStep === "summary";
    const next = await mutate({ type: "viewSummary", view });
    if (!sameStage) selectDraft(next);
  };
  const resolve = async (
    resolution: "accepted" | "keptOriginal" | "skipped" | "discarded",
    finalText?: string,
  ) => {
    const snapshot = draftRef.current;
    const discardEmptyDraft =
      snapshot.pointId &&
      !snapshot.text.trim() &&
      (resolution === "discarded" || resolution === "skipped");
    if (!discardEmptyDraft) await flushPoint();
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
      const point = next.steps[0].points.find((point) => point.id === pointId);
      if (point?.finalText)
        setDraft({ ...draftRef.current, text: point.finalText, dirty: false });
    }
    if (discardEmptyDraft) {
      const point = next.steps
        .flatMap((step) => step.points)
        .find((point) => point.id === pointId)!;
      setDraft({ ...snapshot, text: point.originalText, dirty: false });
    }
  };

  const startAgent = async (
    operation: Operation,
    selection: ReviewerAgentSelection,
    {
      retry = false,
      promptText,
      retryContexts,
    }: {
      retry?: boolean;
      promptText?: string;
      retryContexts?: ReviewerContext[];
    } = {},
  ) => {
    if (closing.current || runningRef.current || !projectRoot || !mainPdf)
      return;
    const requestId = crypto.randomUUID();
    const request = { requestId, operation };
    runningRef.current = request;
    setRunning(request);
    setStream("");
    setError(null);
    const work = (async () => {
      try {
        await flush();
        let state = current.current!;
        let stage = state.steps.find((step) => step.id === state.viewingStep)!;
        if (!stage.selectedConversationId) {
          state = await mutate({
            type: "newConversation",
            step: state.viewingStep,
          });
          stage = state.steps.find((step) => step.id === state.viewingStep)!;
        }
        const conversationId = stage.selectedConversationId!;
        if (operation === "critique" || promptText !== undefined) {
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
        const requiresText =
          operation === "critique" || promptText !== undefined || retry;
        const attachText =
          requiresText || (operation === "discuss" && Boolean(stageText));
        const pointId =
          attachText &&
          selected &&
          isListedPoint(selected) &&
          !isResolvedPoint(selected)
            ? selected.id
            : undefined;
        const sendingMessage = operation === "discuss" && !retry;
        if (sendingMessage && !message.trim())
          throw new Error("Enter a message first.");
        if ((operation === "critique" || retry || promptText) && !pointId)
          throw new Error(
            state.viewingStep === "summary"
              ? "Write your summary first."
              : "Write your text first.",
          );
        const contexts =
          retry && retryContexts
            ? retryContexts.filter((context) => context.kind !== "reviewText")
            : selectionContexts.map((context) => context.request);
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
        if (canceledRequests.current.has(requestId)) return;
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
          !retry &&
          selectionContexts.some((context) => context.paperY !== undefined)
        ) {
          paperPositions.current.set(requestId, [
            ...(point ? [undefined] : []),
            ...selectionContexts.map((context) => context.paperY),
          ]);
        }
        setStageTextRemoved(false);
        setReviewSelection(null);
        setPinnedContexts([]);
        const reply = await invoke<AgentReply>("reviewer_agent_start", {
          requestId,
          conversationId,
          ...selection,
          reviewerPrompt: useSettingsStore.getState().reviewerAgentPrompt,
          operation,
          paperFiles,
          contexts,
          ...(point
            ? { pointId: point.id, pointRevision: point.revision }
            : { step: state.viewingStep }),
          ...(sendingMessage && !point ? { text: message } : {}),
        });
        const locations = [];
        const papers = new Map(paperFiles.map((paper) => [paper.file, paper]));
        for (const source of reply.sources ?? []) {
          let paper = papers.get(source.file);
          if (!paper || paper.documentRevision !== source.documentRevision)
            continue;
          let regions = paperEvidence.locateReviewEvidence(
            projectRoot,
            paper,
            source.page,
            source.quote,
          );
          if (regions === undefined) {
            // Geometry for a supporting file can fall out of the bounded cache.
            try {
              paper = await paperEvidence.prepareReviewPaper(
                projectRoot,
                source.file,
              );
            } catch {
              continue;
            }
            papers.set(source.file, paper);
            if (paper.documentRevision === source.documentRevision)
              regions = paperEvidence.locateReviewEvidence(
                projectRoot,
                paper,
                source.page,
                source.quote,
              );
          }
          if (regions) locations.push({ id: source.id, regions });
        }
        if (locations.length)
          apply(
            await invoke<ReviewWorkflow>("reviewer_comments_locate_sources", {
              requestId,
              locations,
            }),
          );
        else if (reply.workflow) apply(reply.workflow);
      } catch (error) {
        await reload().catch(() => {});
        setError(String(error));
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
  const generate = async (replaceEdited = false) => {
    await flush();
    await mutate({ type: "generateOutputs", replaceEdited });
  };
  const exportOutput = async (kind: "review" | "trace") => {
    await flush();
    await invoke("desktop:reviewer:export", { kind });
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
  const conversations = stage?.conversations ?? [];
  const activeConversation = conversations.find(
    (conversation) => conversation.id === stage?.selectedConversationId,
  );
  useEffect(() => {
    setStageTextRemoved(false);
    setReviewSelection(null);
    setPinnedContexts([]);
  }, [guided, workflow?.reviewId, stage?.id, activeConversation?.id]);

  const text = draft.dirty
    ? draft.text
    : ((point &&
        (isResolvedPoint(point) ? point.finalText : point.proposedText)) ??
      draft.text);
  const selectionContexts = useMemo<ComposerContext[]>(() => {
    if (!reviewSelection?.text.trim() || !stage) return pinnedContexts;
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
      return pinnedContexts;
    return [...pinnedContexts, { request, badge }];
  }, [reviewSelection, pinnedContexts, text, stage?.id]);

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
      selection: Pick<
        PdfTextSelection,
        "pageNumber" | "text" | "pdfX" | "pdfY"
      >,
    ) => {
      if (!selection.text.trim()) return;
      const { pageNumber: page, text, pdfX, pdfY } = selection;
      const request: ReviewerContext = {
        kind: "paperSelection",
        label: pdfSelectionLabel(page, file, text),
        file,
        page,
        text,
      };
      const badge = reviewContextBadge(request);
      badge.selectionKey = pdfSelectionKey(badge.pdf!, pdfX, pdfY, text);
      badge.selectionPinned = true;
      setPinnedContexts((current) =>
        current.some(
          (context) => context.badge.selectionKey === badge.selectionKey,
        )
          ? current
          : [...current, { request, badge, paperY: pdfY }],
      );
    },
    [],
  );
  const pinContext = (badge: ChatContextBadge) => {
    const context = composerContexts.find((item) => item.badge === badge);
    if (context?.request.kind !== "reviewSelection" || badge.selectionPinned)
      return;
    setPinnedContexts((current) => [
      ...current,
      { ...context, badge: { ...badge, selectionPinned: true } },
    ]);
  };
  const removeContext = (badge: ChatContextBadge) => {
    if (badge === stageText?.badge) {
      setStageTextRemoved(true);
      return;
    }
    // Removing a pinned selection should also dismiss its identical live selection.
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
    )
      setReviewSelection(null);
    setPinnedContexts((current) =>
      current.filter((item) => item.badge !== badge),
    );
  };
  // Keep a human action's save and decision together. Otherwise a fast next
  // navigation could change the selected point while resolution awaits a save.
  const perform = <T>(operation: () => Promise<T>): Promise<T> => {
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
    scores,
    outputs,
    outputDirty: outputsRef.current.dirty,
    error,
    loading,
    saving: saving > 0,
    acting: acting > 0,
    running,
    stream,
    discussionText,
    composerContexts,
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
    newConversation: () => perform(newConversation),
    selectConversation: (id: string) => perform(() => selectConversation(id)),
    navigateSummary: (view: "writing" | "discussion") =>
      perform(() => navigateSummary(view)),
    navigate: (...args: Parameters<typeof navigate>) =>
      perform(() => navigate(...args)),
    resolve: (...args: Parameters<typeof resolve>) =>
      perform(() => resolve(...args)),
    startAgent: (...args: Parameters<typeof startAgent>) =>
      perform(() => startAgent(...args)),
    retryResponse: (
      operation: "critique" | "discuss",
      selection: ReviewerAgentSelection,
      contexts?: ReviewerContext[],
    ) =>
      perform(() =>
        startAgent(operation, selection, {
          retry: true,
          retryContexts: contexts,
        }),
      ),
    cancel,
    flush,
    generate: (...args: Parameters<typeof generate>) =>
      perform(() => generate(...args)),
    exportOutput: (...args: Parameters<typeof exportOutput>) =>
      perform(() => exportOutput(...args)),
    outputKind,
    selectOutput: (kind: "review" | "trace") =>
      perform(async () => {
        await flush();
        if (current.current?.viewingStep !== "review") await navigate("review");
        setOutputKind(kind);
        try {
          if (current.current)
            localStorage.setItem(
              `catalex-review-output:${current.current.reviewId}`,
              kind,
            );
        } catch {
          /* Keep navigation available without local storage. */
        }
      }),
    assessmentSection,
    selectAssessmentSection: (section: string) =>
      perform(async () => {
        await flush();
        if (current.current?.viewingStep !== "assessment")
          await navigate("assessment");
        setAssessmentSection(section);
        try {
          if (current.current)
            localStorage.setItem(
              `catalex-assessment-section:${current.current.reviewId}`,
              section,
            );
        } catch {
          /* Selection remains usable without local storage. */
        }
      }),
    configure: (...args: Parameters<typeof configure>) =>
      perform(() => configure(...args)),
    setPointText: (text: string) =>
      setDraft({
        ...draftRef.current,
        text,
        dirty: true,
        generation: draftRef.current.generation + 1,
      }),
    setScores: (next: ReviewScore[]) => {
      scoresRef.current = { value: next, dirty: true };
      setScoresState(next);
    },
    setOutputs: (next: { review: string; trace: string }) => {
      outputsRef.current = { value: next, dirty: true };
      setOutputsState(next);
    },
  };
}

export type ReviewerWorkflowController = ReturnType<typeof useReviewerWorkflow>;
