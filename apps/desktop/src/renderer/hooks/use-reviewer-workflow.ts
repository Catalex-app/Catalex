import type { ReviewerAgentSelection } from "./use-reviewer-agent-selection";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import {
  loadReviewWorkflow,
  updateReviewWorkflow,
  registerReviewerWorkflowFlush,
  type ReviewAction,
  type ReviewDimension,
  type ReviewPoint,
  type ReviewScore,
  type ReviewStep,
  type ReviewWorkflow,
} from "@/lib/reviewer-workflow";

type Operation = "critique" | "discuss" | "suggest" | "split";
interface PointDraft {
  step: ReviewStep;
  pointId: string | null;
  text: string;
  dirty: boolean;
  generation: number;
}
interface AgentReply {
  workflow: ReviewWorkflow | null;
  result: {
    response: string;
    points: string[];
    evidence: { page: number; quote: string }[];
  };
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
) {
  const [workflow, setWorkflow] = useState<ReviewWorkflow | null>(null);
  const current = useRef<ReviewWorkflow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(0);
  const [acting, setActing] = useState(0);
  const actions = useRef<Promise<unknown>>(Promise.resolve());
  const closing = useRef(false);
  const [draft, setDraftState] = useState<PointDraft>(emptyDraft);
  const draftRef = useRef(draft);
  const [discussionText, setDiscussionText] = useState("");
  const discussionDraft = useRef<{
    pointId: string | null;
    text: string;
    dirty: boolean;
  }>({ pointId: null, text: "", dirty: false });
  const [running, setRunning] = useState<{
    requestId: string;
    operation: Operation;
  } | null>(null);
  const runningRef = useRef(running);
  const runningWork = useRef<Promise<void> | null>(null);
  const canceledRequests = useRef(new Set<string>());
  const [stream, setStream] = useState("");
  const [splitPoints, setSplitPoints] = useState<string[] | null>(null);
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
  const selectDraft = useCallback(
    (next: ReviewWorkflow) => {
      const point = next.steps
        .find((step) => step.id === next.viewingStep)
        ?.points.find((point) => point.id === next.viewingPointId);
      setDraft({
        step: next.viewingStep,
        pointId: point?.id ?? null,
        text: point?.originalText ?? "",
        dirty: false,
        generation: draftRef.current.generation + 1,
      });
      discussionDraft.current = {
        pointId: point?.id ?? null,
        text: point?.discussionDraft ?? "",
        dirty: false,
      };
      setDiscussionText(point?.discussionDraft ?? "");
      setSplitPoints(null);
    },
    [setDraft],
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
              "A saved point cannot be empty. Keep its text or discard the point.",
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
    if (discussionDraft.current.dirty && discussionDraft.current.pointId) {
      const snapshot = discussionDraft.current;
      await mutate({
        type: "setDiscussionDraft",
        pointId: snapshot.pointId!,
        text: snapshot.text,
      });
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

  const navigate = async (step: ReviewStep, pointId?: string) => {
    await flush();
    selectDraft(await mutate({ type: "view", step, pointId }));
  };
  const newPoint = async () => {
    await flush();
    setDraft({
      step: current.current!.viewingStep,
      pointId: null,
      text: "",
      dirty: false,
      generation: draftRef.current.generation + 1,
    });
    setDiscussionText("");
    discussionDraft.current = { pointId: null, text: "", dirty: false };
    setSplitPoints(null);
  };
  const advance = async () => {
    await flush();
    selectDraft(await mutate({ type: "advance" }));
  };
  const skip = async () => {
    await flush();
    await mutate({ type: "skipStep", step: current.current!.viewingStep });
    selectDraft(await mutate({ type: "advance" }));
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
    if (!pointId) throw new Error("Save a point first.");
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
    reuseDiscussion = false,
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
        if (operation !== "split") await flush();
        let state = current.current!;
        if (operation === "critique" && draftRef.current.pointId) {
          state = await mutate({
            type: "submitPoint",
            pointId: draftRef.current.pointId,
          });
        }
        if (operation === "discuss" && !reuseDiscussion) {
          const pointId = draftRef.current.pointId;
          if (!pointId || !discussionText.trim())
            throw new Error("Enter a message to discuss this point.");
          state = await mutate({
            type: "discuss",
            pointId,
            text: discussionText,
          });
          discussionDraft.current = { pointId, text: "", dirty: false };
          setDiscussionText("");
        }
        const point = state.steps
          .flatMap((step) => step.points)
          .find((point) => point.id === draftRef.current.pointId);
        if ((operation === "critique" || operation === "discuss") && !point)
          throw new Error("Enter a point first.");
        const { prepareReviewPaper } = await import("@/lib/reviewer-evidence");
        const paper = await prepareReviewPaper(projectRoot, mainPdf);
        if (canceledRequests.current.has(requestId)) return;
        const reply = await invoke<AgentReply>("reviewer_agent_start", {
          requestId,
          ...selection,
          operation,
          paper,
          ...(point && operation !== "suggest" && operation !== "split"
            ? { pointId: point.id, pointRevision: point.revision }
            : { step: state.viewingStep }),
          ...(operation === "split" ? { text: draftRef.current.text } : {}),
        });
        if (reply.workflow) apply(reply.workflow);
        if (operation === "suggest" && reply.workflow)
          selectDraft(reply.workflow);
        if (operation === "split") setSplitPoints(reply.result.points);
      } catch (error) {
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
  const useSplitPoints = async () => {
    if (!splitPoints?.length) return;
    await flushPoint();
    const pointId = draftRef.current.pointId;
    if (pointId)
      await mutate({ type: "resolvePoint", pointId, resolution: "discarded" });
    const next = await mutate({
      type: "addPoints",
      step: draftRef.current.step,
      texts: splitPoints,
    });
    selectDraft(next);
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
    point,
    draft,
    scores,
    outputs,
    outputDirty: outputsRef.current.dirty,
    error,
    loading,
    saving: saving > 0,
    acting: acting > 0,
    running,
    stream,
    splitPoints,
    discussionText,
    setDiscussionText: (text: string) => {
      discussionDraft.current = {
        pointId: draftRef.current.pointId,
        text,
        dirty: true,
      };
      setDiscussionText(text);
    },
    setError,
    reload,
    navigate: (...args: Parameters<typeof navigate>) =>
      perform(() => navigate(...args)),
    newPoint: () => perform(newPoint),
    advance: () => perform(advance),
    skip: () => perform(skip),
    resolve: (...args: Parameters<typeof resolve>) =>
      perform(() => resolve(...args)),
    startAgent: (...args: Parameters<typeof startAgent>) =>
      perform(() => startAgent(...args)),
    retryResponse: (selection: ReviewerAgentSelection) =>
      perform(() => {
        const selected = current.current?.steps
          .flatMap((step) => step.points)
          .find((point) => point.id === draftRef.current.pointId);
        const last = selected?.discussion[selected.discussion.length - 1];
        return startAgent(
          last?.role === "human" && last.text !== selected?.submittedText
            ? "discuss"
            : "critique",
          selection,
          true,
        );
      }),
    cancel,
    flush,
    generate: (...args: Parameters<typeof generate>) =>
      perform(() => generate(...args)),
    exportOutput: (...args: Parameters<typeof exportOutput>) =>
      perform(() => exportOutput(...args)),
    configure: (...args: Parameters<typeof configure>) =>
      perform(() => configure(...args)),
    useSplitPoints: () => perform(useSplitPoints),
    attachEvidence: (pointId: string, evidenceIds: string[]) =>
      perform(() => mutate({ type: "attachEvidence", pointId, evidenceIds })),
    dismissSplit: () => setSplitPoints(null),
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
