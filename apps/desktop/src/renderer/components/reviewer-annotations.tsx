import { SEND_TO_CHAT_LABEL } from "@/components/workspace/editor/selection-toolbar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageSquareTextIcon, MessagesSquareIcon } from "lucide-react";
import { invoke } from "@/lib/desktop/core";
import { listen } from "@/lib/desktop/event";
import {
  storedCommentColor,
  type CommentColor,
  type StoredCommentColor,
} from "@/lib/comment-colors";
import {
  prepareReviewPaper,
  locateReviewEvidence,
  type ReviewRect,
} from "@/lib/reviewer-evidence";
import { registerReviewerWorkflowFlush } from "@/lib/reviewer-workflow";
import type { PdfSource } from "@/lib/mupdf/pdf-source";
import type { PdfAnnotationAdapter } from "@/components/workspace/preview/pdf-preview";
import type { PdfTextSelection } from "@/components/workspace/preview/pdf-viewer";
import type { PdfCommentTarget } from "@/components/workspace/preview/pdf-comments";
import { toast } from "sonner";
import {
  COMMENT_DRAFT_EVENT,
  closeCommentDraft,
  getCommentDraft,
  setCommentDraft,
} from "@/components/workspace/editor/comment-draft-history";
import { isCommentHighlight } from "@/components/workspace/editor/inline-comments";
import { trackCommentSaving } from "@/components/workspace/editor/comment-save-state";
import { useSettingsStore } from "@/stores/settings-store";

export interface ReviewEvidence {
  id: string;
  documentRevision: string;
  filePath: string;
  page: number;
  rects: ReviewRect[];
  quote: string;
  kind: "human" | "assistant";
  text: string;
  color?: StoredCommentColor;
  pointId: string | null;
  createdAt: string;
  updatedAt: string;
  number?: number;
  resolved?: boolean;
  deleted?: boolean;
}
interface EvidenceState {
  revision: number;
  anchors: ReviewEvidence[];
  documents: {
    filePath: string;
    currentRevision: string | null;
    error: string | null;
  }[];
}
export interface ReviewCitation {
  id?: string;
  page: number;
  quote: string;
  documentRevision?: string;
  pointId?: string | null;
}

interface EvidenceDraft {
  id: string;
  text: string;
  dirty: boolean;
  isNewDraft: boolean;
}

function evidenceComment(
  anchor: ReviewEvidence,
  editing?: EvidenceDraft | null,
): PdfCommentTarget["comment"] {
  const draft = editing?.id === anchor.id ? editing : undefined;
  return {
    id: anchor.id,
    color: anchor.kind === "human" ? anchor.color : undefined,
    number: anchor.number,
    from: anchor.page,
    to: anchor.page + 1,
    line: anchor.page,
    text: anchor.text || (anchor.kind === "assistant" ? anchor.quote : ""),
    createdAt: anchor.createdAt,
    annotationKind: anchor.kind,
    isEditing: !!draft,
    isNewDraft: draft?.isNewDraft,
    draftText: draft?.text,
  };
}

/** Adapts PDF-native evidence to the shared selection toolbar/comment cards. */
export function useReviewerAnnotations({
  projectRoot,
  mainPdf,
  filePath,
  source,
  workflowRevision,
  onViewFile,
  onSendToChat,
  onAttach,
  reviewId,
}: {
  reviewId?: string;
  projectRoot?: string;
  mainPdf?: string | null;
  filePath: string;
  source: PdfSource | null;
  workflowRevision?: number;
  onViewFile: (path: string) => void;
  onSendToChat?: (file: string, selection: PdfTextSelection) => void;
  onAttach?: (id: string) => Promise<unknown>;
}) {
  const [state, setState] = useState<EvidenceState | null>(null);
  const current = useRef<EvidenceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [visibleRevision, setVisibleRevision] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<
    NonNullable<PdfAnnotationAdapter["navigation"]> & { file?: string }
  >();
  const showPaperSelection = (file: string, page: number, y?: number) => {
    onViewFile(file);
    setNavigation({ id: ++generation.current, file, page, y });
  };
  const [editing, setEditing] = useState<EvidenceDraft | null>(null);
  const editingRef = useRef(editing);
  const scopeRoot = JSON.stringify(["reviewer", reviewId ?? projectRoot]);
  const fullWidth = useSettingsStore((s) => s.pdfCommentFullWidth);
  const setFullWidth = useSettingsStore((s) => s.setPdfCommentFullWidth);
  const failedAction = useRef<unknown>(null);
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const generation = useRef(0);
  const edit = useCallback((next: typeof editing) => {
    editingRef.current = next;
    setEditing(next);
  }, []);
  const apply = useCallback((next: EvidenceState) => {
    if ((current.current?.revision ?? -1) > next.revision) return;
    current.current = next;
    setState(next);
  }, []);
  const reload = useCallback(async () => {
    if (!mainPdf) return;
    const next = await invoke<EvidenceState>("reviewer_evidence_load");
    apply(next);
  }, [mainPdf, apply]);
  useEffect(() => {
    void reload().catch((error) => setError(String(error)));
  }, [reload, workflowRevision]);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const refresh = () => {
      void reload().catch((error) => setError(String(error)));
    };
    window.addEventListener("focus", refresh);
    void listen<{ projectRoot: string }>(
      "project-files-changed",
      ({ payload }) => {
        if (payload.projectRoot === projectRoot) refresh();
      },
    )
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
      window.removeEventListener("focus", refresh);
    };
  }, [projectRoot, reload]);
  useEffect(() => {
    let cancelled = false;
    setVisibleRevision(null);
    if (projectRoot && filePath && source)
      void prepareReviewPaper(projectRoot, filePath, source)
        .then((paper) => {
          if (!cancelled) setVisibleRevision(paper.documentRevision);
        })
        .catch((error) => {
          if (!cancelled) setError(String(error));
        });
    return () => {
      cancelled = true;
    };
  }, [projectRoot, filePath, source]);
  const mutate = useCallback(
    (action: unknown) => {
      const work = pending.current
        .catch(() => {})
        .then(async () => {
          try {
            if (!current.current) await reload();
            if (!current.current) throw new Error("Comments are not loaded.");
            const next = await invoke<EvidenceState>(
              "reviewer_evidence_update",
              { expectedRevision: current.current.revision, action },
            );
            apply(next);
            failedAction.current = null;
            setError(null);
            return next;
          } catch (error) {
            failedAction.current = action;
            await reload().catch(() => {});
            setError(String(error));
            throw error;
          }
        });
      pending.current = work;
      return work;
    },
    [apply, reload],
  );
  const flush = useCallback(async () => {
    await pending.current.catch(() => {});
    if (failedAction.current) await mutate(failedAction.current);
    const draft = editingRef.current;
    if (!draft) return;
    const anchor = current.current?.anchors.find((a) => a.id === draft.id);
    if (draft.isNewDraft && !draft.text.trim() && !anchor?.text.trim()) {
      await mutate({ type: "remove", id: draft.id });
      if (editingRef.current === draft) edit(null);
      return;
    }
    if (!draft.dirty) return;
    if (draft.text.trim() || anchor?.kind === "human")
      await mutate({
        type: "updateNote",
        id: draft.id,
        text: draft.text.trim() ? draft.text : "",
      });
    if (editingRef.current === draft)
      edit({ ...draft, dirty: false, isNewDraft: false });
  }, [edit, mutate]);
  useEffect(() => registerReviewerWorkflowFlush(flush), [flush]);
  useEffect(() => {
    const update = (event: Event) => {
      const { scope, id, draft } = (event as CustomEvent).detail;
      const active = editingRef.current;
      if (
        scope.root !== scopeRoot ||
        !draft ||
        !active ||
        active.id !== id ||
        active.text === draft.text
      )
        return;
      edit({ ...active, text: draft.text, dirty: true });
    };
    window.addEventListener(COMMENT_DRAFT_EVENT, update);
    return () => window.removeEventListener(COMMENT_DRAFT_EVENT, update);
  }, [scopeRoot, edit]);
  useEffect(() => {
    if (error)
      toast.error("Comment could not be updated", { description: error });
  }, [error]);

  const showEvidence = useCallback(
    async (citation: ReviewCitation) => {
      try {
        await flush();
        await reload();
        const anchor = current.current?.anchors.find(
          (anchor) => anchor.id === citation.id,
        );
        const file = anchor?.filePath ?? mainPdf;
        if (!file || !projectRoot) return;
        const paper = await prepareReviewPaper(projectRoot, file);
        if (
          (anchor?.documentRevision ??
            citation.documentRevision ??
            paper.documentRevision) !== paper.documentRevision
        )
          throw new Error(
            "This citation belongs to an earlier PDF. Its original passage is preserved.",
          );
        if (anchor && anchor.rects.length === 0) {
          const rects = locateReviewEvidence(
            projectRoot,
            paper,
            anchor.page,
            anchor.quote,
          );
          if (rects)
            await mutate({
              type: "locateEvidence",
              id: anchor.id,
              documentRevision: paper.documentRevision,
              rects,
            });
        }
        onViewFile(file);
        setNavigation({
          id: ++generation.current,
          page: anchor?.page ?? citation.page,
          commentId: anchor?.id,
        });
        setError(null);
      } catch (error) {
        setError(String(error));
      }
    },
    [flush, reload, mainPdf, projectRoot, mutate, onViewFile],
  );

  const addAnnotation = useCallback(
    async (
      selection: PdfTextSelection,
      color: CommentColor,
      isNote: boolean,
    ) => {
      try {
        await flush();
        if (!projectRoot || !source) return;
        const paper = await prepareReviewPaper(projectRoot, filePath, source);
        const rects = locateReviewEvidence(
          projectRoot,
          paper,
          selection.pageNumber,
          selection.text,
          { x: selection.pdfX, y: selection.pdfY },
        );
        if (!rects)
          throw new Error(
            "This selection could not be located in the PDF. Select text on one page and try again.",
          );
        const next = await mutate({
          type: "add",
          anchor: {
            documentRevision: paper.documentRevision,
            filePath,
            page: selection.pageNumber,
            rects,
            quote: selection.text,
            kind: "human",
            text: "",
            color: storedCommentColor(color),
          },
        });
        const anchor = next.anchors[next.anchors.length - 1];
        selection.clear();
        if (anchor && isNote) {
          edit({ id: anchor.id, text: "", dirty: false, isNewDraft: true });
          setNavigation({
            id: ++generation.current,
            page: anchor.page,
            commentId: anchor.id,
          });
        }
      } catch (error) {
        setError(String(error));
      }
    },
    [edit, filePath, flush, mutate, projectRoot, source],
  );

  const documentCurrent = useCallback(
    (anchor: ReviewEvidence) =>
      state?.documents.find((doc) => doc.filePath === anchor.filePath)
        ?.currentRevision === anchor.documentRevision,
    [state],
  );
  const targets = useMemo<PdfCommentTarget[]>(
    () =>
      (state?.anchors ?? [])
        .filter(
          (anchor) =>
            !anchor.deleted &&
            !anchor.resolved &&
            anchor.filePath === filePath &&
            anchor.documentRevision === visibleRevision &&
            documentCurrent(anchor) &&
            anchor.rects.length,
        )
        .map((anchor) => ({
          filePath: anchor.filePath,
          comment: evidenceComment(anchor, editing),
          firstLine: anchor.page,
          lastLine: anchor.page,
          sourceText: anchor.quote,
          sourceBefore: "",
          sourceAfter: "",
          pdfAnchor: { page: anchor.page, rects: anchor.rects },
        })),
    [state, filePath, visibleRevision, documentCurrent, editing],
  );
  const pdfAnnotations = useMemo<PdfAnnotationAdapter>(
    () => ({
      context: {
        targets,
        lookup: async () => [],
        navigate: (target) =>
          setNavigation({
            id: ++generation.current,
            page: target.pdfAnchor!.page,
            commentId: target.comment.id,
          }),
      },
      actionsFor: (target) => {
        const id = target.comment.id;
        const highlight = isCommentHighlight(target.comment);
        const historyScope = { root: scopeRoot, filePath: target.filePath };
        const run = async (action: unknown) => {
          const saving = trackCommentSaving(scopeRoot, id);
          saving(true);
          try {
            return await mutate(action);
          } finally {
            saving(false);
          }
        };
        return {
          historyScope,
          fullWidth,
          onToggleFullWidth: () => setFullWidth(!fullWidth),
          onAttach:
            onAttach && !highlight
              ? () => {
                  void flush()
                    .then(() => onAttach(id))
                    .catch(() => {});
                }
              : undefined,
          onSave: (_id, text) => {
            const draft = editingRef.current;
            if (draft?.id !== id) return;
            const note = text.trim() ? text : "";
            if (
              !note &&
              (draft.isNewDraft ||
                target.comment.annotationKind === "assistant")
            )
              return;
            edit({ ...draft, text: note, dirty: true });
            void run({ type: "updateNote", id, text: note })
              .then(() => {
                closeCommentDraft(historyScope, id);
                if (editingRef.current?.id === id) edit(null);
              })
              .catch(() => {});
          },
          onEdit: () => {
            const anchor = current.current?.anchors.find(
              (item) => item.id === id,
            );
            if (!anchor) return;
            void flush()
              .then(() => {
                const draft = getCommentDraft(historyScope, id);
                edit({
                  id,
                  text:
                    draft?.text ??
                    (anchor.text ||
                      (anchor.kind === "assistant" ? anchor.quote : "")),
                  dirty: !!draft,
                  isNewDraft: false,
                });
                if (highlight && !draft)
                  setCommentDraft(historyScope, id, {
                    comment: { ...target.comment, isEditing: true },
                    text: "",
                  });
              })
              .catch(() => {});
          },
          onCancel: () => {
            closeCommentDraft(historyScope, id);
            const isNewDraft =
              editingRef.current?.id === id && editingRef.current.isNewDraft;
            edit(null);
            if (isNewDraft) void run({ type: "remove", id }).catch(() => {});
          },
          onDelete: () => {
            void run({ type: "remove", id })
              .then(() => {
                closeCommentDraft(historyScope, id);
                if (editingRef.current?.id === id) edit(null);
              })
              .catch(() => {});
          },
          onResolve: () => {
            void run({ type: "setResolved", id, resolved: true }).catch(
              () => {},
            );
          },
          onColor:
            target.comment.annotationKind === "human"
              ? (color) =>
                  void run({
                    type: "setColor",
                    id,
                    color: storedCommentColor(color),
                  }).catch(() => {})
              : undefined,
        };
      },
      selectionActions: [
        {
          id: "comment",
          label: "Comment",
          icon: <MessageSquareTextIcon className="size-4" />,
          isAI: false,
        },
        ...(onSendToChat
          ? [
              {
                id: "send-to-chat",
                label: SEND_TO_CHAT_LABEL,
                icon: <MessagesSquareIcon className="size-4" />,
                isAI: false,
              },
            ]
          : []),
      ],
      onHighlight: (selection, color) => {
        void addAnnotation(selection, color, false);
      },
      onSelectionAction: (action, selection) => {
        if (action === "comment") {
          void addAnnotation(
            selection,
            useSettingsStore.getState().lastCommentColor,
            true,
          );
        } else if (action === "send-to-chat" && onSendToChat) {
          onSendToChat(filePath, selection);
          selection.clear();
          return "dismiss";
        }
      },
      navigation:
        !navigation?.file || navigation.file === filePath
          ? navigation
          : undefined,
      scopeKey: scopeRoot,
      comments: (state?.anchors ?? [])
        .filter((a) => a.filePath === filePath && !a.deleted && !a.resolved)
        .map((anchor) => evidenceComment(anchor, editing)),
      onNavigateComment: (id) => {
        void showEvidence({ id, page: 1, quote: "" });
      },
    }),
    [
      targets,
      flush,
      edit,
      editing,
      mutate,
      addAnnotation,
      navigation,
      scopeRoot,
      fullWidth,
      setFullWidth,
      onAttach,
      onSendToChat,
      state,
      filePath,
      showEvidence,
    ],
  );

  return {
    pdfAnnotations,
    showEvidence,
    showPaperSelection,
    evidence: state?.anchors ?? [],
  };
}
