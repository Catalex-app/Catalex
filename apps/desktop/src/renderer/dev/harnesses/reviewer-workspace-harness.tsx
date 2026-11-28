import { useEffect, useState } from "react";
import { ThemeProvider } from "next-themes";
import type { ReviewEvidence } from "@/components/reviewer-annotations";
import { ReviewerProjectScreen } from "@/components/reviewer-project";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import { browserHarness } from "@/lib/desktop/bridge";
import { ensureDesktopBrowserMocks } from "../desktop-browser-mocks";
import type { ReviewerProject } from "@/lib/reviewer-project";
import type { ReviewAction } from "@/lib/reviewer-workflow";
import { createReviewerWorkflowFixture } from "./reviewer-workflow-fixture";

declare global {
  interface Window {
    __reviewerHarness?: ReturnType<typeof createReviewerWorkflowFixture>;
  }
}

const PROJECT_ROOT = "/tmp/reviewer-workspace-harness";

/** Uses the production shell and PDF renderer with only filesystem/IPC fixtures. */
export function ReviewerWorkspaceHarness() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    ensureDesktopBrowserMocks();
    const harness = browserHarness()!;
    const previousInvoke = harness.invoke;
    const fixture = createReviewerWorkflowFixture({
      demo: new URLSearchParams(window.location.search).get("demo") === "all",
    });
    window.__reviewerHarness = fixture;
    const query = new URLSearchParams(window.location.search);
    // `?many` reviews thirty long-named files, to check lists that overflow.
    const many = query.has("many")
      ? Array.from(
          { length: 30 },
          (_, index) =>
            `supplementary/extra_ablations_router_sparsity_sweep_and_seed_variance_v${index + 1}.pdf`,
        )
      : [];
    const project: ReviewerProject = {
      id: "reviewer-project-fixture",
      role: "reviewer",
      review: {
        id: "review-fixture",
        version: 1,
        reviewerProjectId: "reviewer-project-fixture",
        revision: 0,
        ...(query.has("choose")
          ? { mainPdf: null, files: [] }
          : { mainPdf: "paper.pdf", files: ["paper.pdf", ...many] }),
      },
    };
    let evidenceRevision = 0;
    let anchors: ReviewEvidence[] = [];
    const addEvidence = (
      anchor: Omit<ReviewEvidence, "id" | "createdAt" | "updatedAt">,
    ) => {
      const existing = anchors.find(
        (item) =>
          !item.deleted &&
          item.kind === "assistant" &&
          anchor.kind === "assistant" &&
          item.filePath === anchor.filePath &&
          item.documentRevision === anchor.documentRevision &&
          item.pointId === anchor.pointId &&
          item.page === anchor.page &&
          item.quote === anchor.quote,
      );
      if (existing) return existing.id;
      const id = crypto.randomUUID();
      anchors.push({
        ...anchor,
        id,
        number: anchors.length + 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      evidenceRevision++;
      return id;
    };
    harness.invoke = async (command, args, options) => {
      if (command === "reviewer_workflow_load") return fixture.load();
      if (command === "reviewer_workflow_update") {
        const { expectedRevision, action } = args as {
          expectedRevision: number;
          action: ReviewAction;
        };
        return fixture.update(expectedRevision, action);
      }
      if (command === "reviewer_agent_start")
        return fixture.agent(
          args as Parameters<typeof fixture.agent>[0],
          addEvidence,
        );
      if (command === "reviewer_agent_cancel")
        return fixture.cancel((args as { requestId: string }).requestId);
      if (
        command === "reviewer_evidence_load" ||
        command === "reviewer_evidence_update"
      ) {
        if (command.endsWith("update")) {
          const { expectedRevision, action } = args as {
            expectedRevision: number;
            action: {
              type: string;
              id: string;
              text: string;
              color: ReviewEvidence["color"];
              resolved: boolean;
              anchor: ReviewEvidence;
              rects: ReviewEvidence["rects"];
            };
          };
          if (expectedRevision !== evidenceRevision)
            throw new Error("Comments changed");
          if (action.type === "add") addEvidence(action.anchor);
          else {
            if (
              action.type === "setColor" &&
              anchors.some((a) => a.id === action.id && a.kind === "assistant")
            )
              throw new Error("Assistant evidence cannot be recolored");
            anchors = anchors.map((a) =>
              a.id !== action.id
                ? a
                : action.type === "remove"
                  ? { ...a, deleted: true }
                  : action.type === "setResolved"
                    ? { ...a, resolved: action.resolved }
                    : action.type === "locateEvidence"
                      ? { ...a, rects: action.rects }
                      : action.type === "setColor"
                        ? { ...a, color: action.color }
                        : { ...a, text: action.text },
            );
            evidenceRevision++;
          }
        }
        return {
          revision: evidenceRevision,
          anchors: structuredClone(anchors),
          documents: anchors.map((a) => ({
            filePath: a.filePath,
            currentRevision: a.documentRevision,
            error: null,
          })),
        };
      }
      if (command === "desktop:reviewer:export")
        return fixture.export((args as { kind: "review" | "trace" }).kind);
      if (command === "desktop:reviewer:context")
        return { projectRoot: PROJECT_ROOT, project };
      if (command === "set_review_files") {
        const { files } = args as { files: string[] };
        project.review = {
          ...project.review,
          mainPdf: files[0],
          files,
          revision: project.review.revision + 1,
        };
        fixture.setMainPdf(files[0]);
        return project.review;
      }
      if (command === "plugin:fs|exists") {
        const { path } = args as { path: string };
        if (path.startsWith(`${PROJECT_ROOT}/`))
          return useDocumentStore
            .getState()
            .files.some((file) => file.absolutePath === path);
      }
      if (command === "plugin:fs|read_file") {
        const response = await fetch("/examples/paper-standard/main.pdf");
        return new Uint8Array(await response.arrayBuffer());
      }
      if (command === "desktop:reviewer:leave") {
        setReady(false);
        return null;
      }
      return previousInvoke(command, args, options);
    };
    useDocumentStore.setState({
      projectRoot: PROJECT_ROOT,
      projectRole: "reviewer",
      files: [
        "paper.pdf",
        "supplement.pdf",
        "proofs.pdf",
        "notes.md",
        "appendix.md",
        ...many,
      ].map((name) => ({
        id: name,
        name,
        relativePath: name,
        absolutePath: `${PROJECT_ROOT}/${name}`,
        type: name.endsWith(".pdf") ? "pdf" : "other",
        ...(name === "notes.md"
          ? { content: "# Supporting notes\n\nA document with a preview." }
          : name === "appendix.md"
            ? { content: "# Appendix\n\nA second document with a preview." }
            : {}),
        isDirty: false,
      })),
      folders: [],
      activeFileId: "paper.pdf",
      openFileIds: ["paper.pdf"],
      initialized: true,
    });
    useAgentChatStore
      .getState()
      .restoreProjectTabs(PROJECT_ROOT, undefined, undefined, "reviewer");
    setReady(true);
    return () => {
      harness.invoke = previousInvoke;
    };
  }, []);
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <div className="h-screen w-screen">
        {ready ? <ReviewerProjectScreen /> : <div className="p-6">Welcome</div>}
      </div>
    </ThemeProvider>
  );
}
