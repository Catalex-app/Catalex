import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { PdfTextSelection } from "@/components/workspace/preview/pdf-viewer";
import {
  pdfSelectionKey,
  pdfSelectionLabel,
  type ChatContextBadge,
} from "@/lib/chat-context";
import { invoke } from "@/lib/desktop/core";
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
  isTextStage,
  reviewStageStatus,
  type ReviewAction,
  type ReviewDimension,
  type ReviewPoint,
  type ReviewScore,
  type ReviewStep,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";

type PaperSelectionSource = Partial<
  Pick<PdfTextSelection, "source" | "regions" | "clear">
>;

interface PaperContext {
  badge: ChatContextBadge;
  paperY: number;
  paper: PaperSelectionSource;
}

interface PointDraft {
  step: ReviewStep;
  pointId: string | null;
  text: string;
  dirty: boolean;
  generation: number;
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
  mainPdf?: string | null,
  onRevealPaper?: (file: string, page: number, y?: number) => void,
) {
  const [workflow, setWorkflow] = useState<ReviewWorkflow | null>(null);
  const current = useRef<ReviewWorkflow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!mainPdf);
  const [saving, setSaving] = useState(0);
  const [acting, setActing] = useState(0);
  const actions = useRef<Promise<unknown>>(Promise.resolve());
  const closing = useRef(false);
  const [draft, setDraftState] = useState<PointDraft>(emptyDraft);
  const [documentKey, setDocumentKey] = useState(() => crypto.randomUUID());
  const draftRef = useRef(draft);
  const [paperSelection, setPaperSelection] = useState<PaperContext | null>(
    null,
  );
  const [previewKey, setPreviewKey] = useState<string>();
  const paperBadges = useRef(new Map<string, PaperContext>());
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
    },
    [setDraft],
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
      if (!draftRef.current.dirty) selectDraft(next);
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
            // Keep local edits intact when another write wins the revision check.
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

  const flushAssessment = useCallback(async () => {
    if (scoresRef.current.dirty) {
      const snapshot = scoresRef.current.value;
      await mutate({ type: "setAssessment", scores: snapshot });
      if (scoresRef.current.value === snapshot) scoresRef.current.dirty = false;
    }
  }, [mutate]);

  const flush = useCallback(async () => {
    await flushPoint();
    await flushAssessment();
    await queue.current.catch(() => {});
  }, [flushAssessment, flushPoint]);
  const flushForSwitch = useCallback(async () => {
    closing.current = true;
    await actions.current.catch(() => {});
    await flush();
  }, [flush]);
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
    if (!scoresRef.current.dirty) return;
    const timer = setTimeout(
      () => void flushAssessment().catch((error) => setError(String(error))),
      600,
    );
    return () => clearTimeout(timer);
  }, [workflow?.assessment, flushAssessment]);

  const navigate = async (step: ReviewStep, chatId?: string | null) => {
    const chatStage = step === "freeDiscussion" || isTextStage(step);
    let next = current.current;
    if (next?.viewingStep !== step || !chatStage) {
      await flush();
      next = await mutate({ type: "view", step });
      selectDraft(next);
    }
    if (
      chatStage &&
      reviewStageStatus(next, step, draftRef.current) !== "locked"
    )
      selectReviewerStageChat(step, chatId);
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

  useEffect(() => {
    setPaperSelection(null);
    setPreviewKey(undefined);
  }, [workflow?.viewingStep]);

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
      const stage = current.current?.viewingStep;
      if (!stage || (stage !== "freeDiscussion" && !isTextStage(stage))) return;
      const {
        pageNumber: page,
        text,
        pdfX,
        pdfY,
        source,
        regions,
        clear,
      } = selection;
      const pdf = { documentPath: file, kind: "file" as const, page };
      const selectionKey = pdfSelectionKey(pdf, pdfX, pdfY, text);
      const badge: ChatContextBadge = {
        label: pdfSelectionLabel(page, file, text),
        filePath: file,
        selectedText: text,
        pdf,
        selectionKey,
        selectionPinned: pinned,
      };
      const context = {
        badge,
        paperY: pdfY,
        paper: { source, regions, clear },
      };
      paperBadges.current.set(selectionKey, context);
      if (pinned) attachReviewerPaper(stage, badge);
      else setPaperSelection(context);
    },
    [],
  );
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
    previewContext: previewKey
      ? paperBadges.current.get(previewKey)
      : undefined,
    paperComposer: {
      liveContext: paperSelection?.badge ?? null,
      onRemoveLiveContext: () => {
        paperSelection?.paper.clear?.();
        setPaperSelection(null);
        setPreviewKey(undefined);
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
    addPaperContext,
    setError,
    reload,
    navigate: (...args: Parameters<typeof navigate>) =>
      perform(() => navigate(...args)),
    resolve: (...args: Parameters<typeof resolve>) =>
      perform(() => resolve(...args)),
    setStageDone: (done: boolean) =>
      perform(() => setStageDone(workflow?.viewingStep, done)),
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
