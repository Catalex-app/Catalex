import {
  encodeDocumentText,
  normalizeDocumentText,
  proposalMergeText,
} from "@/lib/document-text";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PdfTextSelection } from "@/components/workspace/preview/pdf-viewer";
import {
  pdfSelectionKey,
  pdfSelectionLabel,
  zoteroItemSelectUrl,
  type ChatContextBadge,
} from "@/lib/chat-context";
import { open as openExternal } from "@/lib/desktop/shell";
import {
  reconcileFile,
  type ExternalFileBuffer,
  settleExternalFile,
} from "@/lib/external-file-changes";
import {
  attachReviewerPaper,
  selectReviewerStageChat,
} from "@/lib/reviewer-agent-runtime";
import { SHARED_SESSION_SAVED_EVENT } from "@/lib/workspace-events";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import {
  useProposedChangesStore,
  type ProposedChange,
} from "@/stores/proposed-changes-store";
import { workspaceProjectKey } from "@/lib/agent-workspace";
import {
  exportReviewRecord,
  loadReviewWorkflow,
  STAGE_TEXT_CHANGED,
  updateReviewWorkflow,
  registerReviewerWorkflowFlush,
  registerStageProposalWriter,
  reviewIdForAgentProject,
  reviewerStageVersions,
  isTextStage,
  reviewStageStatus,
  type ReviewAction,
  type ReviewDimension,
  type ReviewScore,
  type ReviewStageProposal,
  type ReviewStageProposalInput,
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

interface StageDraft extends ExternalFileBuffer {
  step: ReviewStep;
  content: string;
  diskContent: string;
  generation: number;
}
const emptyDraft: StageDraft = {
  step: "summary",
  content: "",
  diskContent: "",
  isDirty: false,
  generation: 0,
};
const stageConflictMessage = "Resolve the changes on disk before saving.";

type StageProposalInput = Omit<ReviewStageProposalInput, "proposals"> & {
  proposals: readonly (ReviewStageProposal & {
    workspaceSessionId?: string;
    change?: ProposedChange;
    sourceRevision?: string;
  })[];
  isApplying?: boolean;
  settlementError?: string | null;
};

export const ReviewerStageProposalContext =
  createContext<StageProposalInput | null>(null);

export function useReviewerStageProposalInput(
  reviewId?: string,
): StageProposalInput | null {
  const root = useDocumentStore((state) => state.agentProjectRoot);
  const key =
    reviewId && root && reviewIdForAgentProject(root) === reviewId
      ? workspaceProjectKey({ projectRoot: root, projectRole: "reviewer" })
      : null;
  const changes = useProposedChangesStore((state) =>
    key ? state.changesByProject[key] : undefined,
  );
  const review = useProposedChangesStore((state) =>
    state.activeProjectRoot === key ? state.workspaceReview : null,
  );
  if (!reviewId || !key) return null;
  const visible = review?.isApplying ? review.originalChanges : (changes ?? []);
  const proposals = visible.flatMap((change) => {
    const { workspaceSessionId } = change;
    return workspaceSessionId
      ? reviewerStageVersions(change).map((version) => ({
          ...version,
          proposed: change.conflictContents
            ? proposalMergeText(change.conflictContents)
            : version.proposed,
          change,
          workspaceSessionId,
          sourceRevision: review?.sourceRevision,
        }))
      : [];
  });
  return {
    reviewId,
    proposals,
    isApplying: review?.isApplying,
    settlementError: review?.settlementError,
    settle: async (step, decision, content, deleteFile) => {
      const change = proposals.find(
        (proposal) => proposal.step === step,
      )?.change;
      const store = useProposedChangesStore.getState();
      const current = store.changes.find(({ id }) => id === change?.id);
      if (
        !change ||
        !current ||
        store.activeProjectRoot !== key ||
        workspaceProjectKey(useDocumentStore.getState()) !== key ||
        store.workspaceReview?.sourceRevision !== review?.sourceRevision ||
        current.workspaceSessionId !== change.workspaceSessionId ||
        current.proposalRevision !== change.proposalRevision
      )
        return;
      if (decision === "reject") return store.undoChange(change.id);
      await store.keepChange(change.id, content, deleteFile);
    },
  };
}

export function useReviewerWorkflow(
  reviewId: string,
  mainPdf?: string | null,
  onRevealPaper?: (file: string, page: number, y?: number) => void,
) {
  const proposalInput = useContext(ReviewerStageProposalContext);
  const roundProposalInput =
    proposalInput?.reviewId === reviewId ? proposalInput : null;
  const [workflow, setWorkflow] = useState<ReviewWorkflow | null>(null);
  const current = useRef<ReviewWorkflow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!mainPdf);
  const [saving, setSaving] = useState(0);
  const [acting, setActing] = useState(0);
  const actions = useRef<Promise<unknown>>(Promise.resolve());
  const closing = useRef(false);
  const [draft, setDraftState] = useState<StageDraft>(emptyDraft);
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
  const stageSave = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);

  const setDraft = useCallback((next: StageDraft) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const apply = useCallback(
    (next: ReviewWorkflow, savedStep?: ReviewStep) => {
      if (!mounted.current || next.reviewId !== reviewId) return;
      if (current.current && current.current.revision > next.revision) return;
      current.current = next;
      const draft = draftRef.current;
      const observed = next.steps.find(({ id }) => id === draft.step)?.text;
      if (draft.step !== savedStep && observed !== undefined)
        setDraft(reconcileFile(draft, observed));
      const { dirty, value } = scoresRef.current;
      if (!dirty) scoresRef.current.value = next.assessment;
      setWorkflow(
        dirty ? { ...next, assessment: value, assessmentDone: false } : next,
      );
    },
    [reviewId, setDraft],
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
      const stage = next.steps.find(({ id }) => id === next.viewingStep);
      setDocumentKey(crypto.randomUUID());
      setDraft({
        step: next.viewingStep,
        content: normalizeDocumentText(stage?.text ?? ""),
        diskContent: stage?.text ?? "",
        isDirty: false,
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
      if (!draftRef.current.isDirty) selectDraft(next);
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
          const settlement = action.type === "stageProposalSettled";
          const state =
            current.current ??
            (settlement ? await loadReviewWorkflow(reviewId) : null);
          if (!mounted.current)
            throw new Error("The active review round has changed.");
          if (!state) throw new Error("The review is not loaded.");
          try {
            const next = await updateReviewWorkflow(
              state.revision,
              action,
              reviewId,
            ).catch(async (error) => {
              if (
                !settlement ||
                !String(error).includes("The review changed; reload it")
              )
                throw error;
              const latest = await loadReviewWorkflow(reviewId);
              return updateReviewWorkflow(latest.revision, action, reviewId);
            });
            if (!mounted.current || next.reviewId !== reviewId)
              throw new Error("The active review round has changed.");
            apply(
              next,
              action.type === "setStageText" ? action.step : undefined,
            );
            setError(null);
            return next;
          } catch (error) {
            // Keep local edits intact when another write wins the revision check.
            if (!mounted.current) throw error;
            await loadReviewWorkflow(reviewId)
              .then(apply)
              .catch(() => {});
            if (error !== STAGE_TEXT_CHANGED) setError(String(error));
            throw error;
          }
        })
        .finally(() => setSaving((value) => value - 1));
      queue.current = work;
      return work;
    },
    [apply, reviewId],
  );

  useLayoutEffect(() => {
    if (reviewId) return registerStageProposalWriter(reviewId, mutate);
  }, [mutate, reviewId]);

  const writeStage = useCallback(
    async (
      snapshot: StageDraft,
      text = snapshot.content,
      expected = snapshot.diskContent,
    ) => {
      const content = encodeDocumentText(text, expected);
      await mutate({
        type: "setStageText",
        step: snapshot.step,
        text: content,
        expected,
      });
      const latest = draftRef.current;
      const isDirty = latest.generation !== snapshot.generation;
      setDraft({
        ...latest,
        content: isDirty ? latest.content : normalizeDocumentText(text),
        diskContent: content,
        isDirty,
        externalChange: undefined,
      });
    },
    [mutate, setDraft],
  );

  const flushStage = useCallback(async () => {
    if (stageSave.current) return stageSave.current;
    const save = async () => {
      while (draftRef.current.isDirty) {
        const snapshot = draftRef.current;
        if (snapshot.externalChange) throw new Error(stageConflictMessage);
        try {
          await writeStage(snapshot);
        } catch (error) {
          if (error !== STAGE_TEXT_CHANGED) throw error;
          if (draftRef.current.isDirty) throw new Error(stageConflictMessage);
        }
      }
    };
    const work = save();
    stageSave.current = work;
    try {
      await work;
    } finally {
      if (stageSave.current === work) stageSave.current = null;
    }
  }, [writeStage]);

  const flushAssessment = useCallback(async () => {
    if (scoresRef.current.dirty) {
      const snapshot = scoresRef.current.value;
      await mutate({ type: "setAssessment", scores: snapshot });
      if (scoresRef.current.value === snapshot) scoresRef.current.dirty = false;
    }
  }, [mutate]);

  const flush = useCallback(async () => {
    await flushStage();
    await flushAssessment();
    await queue.current.catch(() => {});
  }, [flushAssessment, flushStage]);
  const flushForSwitch = useCallback(async () => {
    closing.current = true;
    await actions.current.catch(() => {});
    await flush();
  }, [flush]);
  useEffect(
    () =>
      registerReviewerWorkflowFlush(async (reason) => {
        // Finishing a decision can advance the next draft before that action resolves.
        if (reason === "preview" && draftRef.current.externalChange) return;
        if (reason) return flush();
        try {
          await flushForSwitch();
        } finally {
          closing.current = false;
        }
      }),
    [flush, flushForSwitch],
  );
  // A failed save has already reloaded the review, so the same text can be
  // saved again. Retry a few times per edit instead of waiting for a keystroke.
  const [saveRetry, setSaveRetry] = useState(0);
  const saveRetries = useRef({ generation: -1, count: 0 });
  useEffect(() => {
    if (!draft.isDirty || draft.externalChange) return;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(
      () =>
        void flushStage().catch((error) => {
          if (!mounted.current || draftRef.current.externalChange) return;
          setError(String(error));
          const { generation } = draftRef.current;
          if (saveRetries.current.generation !== generation)
            saveRetries.current = { generation, count: 0 };
          if (saveRetries.current.count++ < 3)
            retry = setTimeout(() => setSaveRetry((value) => value + 1), 2000);
        }),
      600,
    );
    return () => {
      clearTimeout(timer);
      clearTimeout(retry);
    };
  }, [draft, flushStage, saveRetry]);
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
  const setStageDone = async (step: ReviewStep | undefined, done: boolean) => {
    if (current.current?.viewingStep !== step) return;
    if (step === "assessment") {
      await flush();
      await mutate({ type: "setAssessmentDone", done });
      return;
    }
    await flushStage();
    const stage = current.current?.steps.find(({ id }) => id === step);
    if (!stage?.text.trim()) return;
    await mutate({ type: "setStageDone", step: stage.id, done });
  };

  const exportOutput = async (kind: "review" | "trace") => {
    await flush();
    await exportReviewRecord(kind, reviewId);
  };
  const configure = async (dimensions: ReviewDimension[]) => {
    await flush();
    await mutate({ type: "configureAssessment", dimensions });
  };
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
  // navigation could change the stage while a status change awaits a save.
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

  const livePaperContexts = useMemo(
    () => (paperSelection ? [paperSelection.badge] : []),
    [paperSelection],
  );
  return {
    workflow,
    draft,
    stageProposals: roundProposalInput?.proposals ?? [],
    stageProposalApplying: roundProposalInput?.isApplying,
    stageProposalError: roundProposalInput?.settlementError,
    settleStageProposal: (
      ...args: Parameters<ReviewStageProposalInput["settle"]>
    ) =>
      perform(async () => {
        if (args[1] !== "reject" || !draftRef.current.externalChange)
          await flushStage();
        await roundProposalInput?.settle(...args);
      }),
    documentKey,
    error,
    editExternalStage: (id: string, reviewContent: string) => {
      const latest = draftRef.current;
      if (latest.externalChange?.id === id)
        setDraft({
          ...latest,
          externalChange: { ...latest.externalChange, reviewContent },
        });
    },
    settleExternalStage: (id: string, text: string | null) =>
      settleExternalFile(
        () =>
          perform(async () => {
            const snapshot = draftRef.current;
            const change = snapshot.externalChange;
            if (change?.id !== id || change.disk === null || text === null)
              throw new Error(
                "The file changed again. Review its latest version.",
              );
            await writeStage(snapshot, text, change.disk).catch((error) => {
              throw error === STAGE_TEXT_CHANGED
                ? new Error(stageConflictMessage)
                : error;
            });
          }),
        setError,
      ),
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
      liveContexts: livePaperContexts,
      onRemoveLiveContext: () => {
        paperSelection?.paper.clear?.();
        setPaperSelection(null);
        setPreviewKey(undefined);
      },
      onActivateContext: (badge: ChatContextBadge) => {
        if (badge.zotero) {
          const url = zoteroItemSelectUrl(
            badge.zotero.libraryId,
            badge.zotero.itemKey,
          );
          if (url) void openExternal(url);
          return;
        }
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
    setStageDone: (done: boolean) =>
      perform(() => setStageDone(workflow?.viewingStep, done)),
    flush,
    exportOutput: (...args: Parameters<typeof exportOutput>) =>
      perform(() => exportOutput(...args)),
    configure: (...args: Parameters<typeof configure>) =>
      perform(() => configure(...args)),
    setStageText: (content: string) => {
      const latest = draftRef.current;
      if (latest.externalChange) return;
      setDraft({
        ...latest,
        content,
        diskContent: latest.isDirty
          ? latest.diskContent
          : (workflow?.steps.find(({ id }) => id === latest.step)?.text ?? ""),
        isDirty: true,
        generation: latest.generation + 1,
      });
    },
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
