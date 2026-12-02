import { useEffect, useState } from "react";
import { ThemeProvider } from "next-themes";
import { ReviewerProjectScreen } from "@/components/reviewer-project";
import { useAgentChatStore } from "@/stores/agent-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import { browserHarness } from "@/lib/desktop/bridge";
import { ensureDesktopBrowserMocks } from "../desktop-browser-mocks";
import type {
  ReviewerProject,
  ReviewRoundAction,
} from "@/lib/reviewer-project";
import type { ReviewAction } from "@/lib/reviewer-workflow";
import { createReviewerWorkflowFixture } from "./reviewer-workflow-fixture";
import { createReviewerRoundsFixture } from "./reviewer-rounds-fixture";

declare global {
  interface Window {
    __reviewerHarness?: ReturnType<typeof createReviewerWorkflowFixture>;
  }
}

const PROJECT_ROOT = "/tmp/reviewer-workspace-harness";

/** Uses the production shell and PDF renderer with only filesystem/IPC fixtures. */
export function ReviewerWorkspaceHarness() {
  const [ready, setReady] = useState(false);
  const [mount, setMount] = useState(0);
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
    const { reviewerProjectId, reviewId } = fixture.load();
    const project: ReviewerProject = {
      id: reviewerProjectId,
      role: "reviewer",
      review: {
        id: reviewId,
        version: 1,
        reviewerProjectId,
        revision: 0,
        ...(query.has("choose")
          ? { mainPdf: null, files: [] }
          : { mainPdf: "paper.pdf", files: ["paper.pdf", ...many] }),
      },
    };
    const rounds = createReviewerRoundsFixture(project, fixture);
    const pdfBytes = async () => {
      const response = await fetch("/examples/paper-standard/main.pdf");
      return new Uint8Array(await response.arrayBuffer());
    };
    harness.invoke = async (command, args, options) => {
      if (command === "detect_editors" && query.has("externalEditors"))
        return [
          { id: "finder", name: "Finder" },
          { id: "vscode", name: "VS Code" },
        ];
      if (command === "reviewer_workflow_load") return fixture.load();
      if (command === "reviewer_workflow_update") {
        const { expectedRevision, action } = args as {
          expectedRevision: number;
          action: ReviewAction;
        };
        return fixture.update(expectedRevision, action);
      }
      if (command === "reviewer_agent_start")
        return fixture.agent(args as Parameters<typeof fixture.agent>[0]);
      if (command === "reviewer_agent_cancel")
        return fixture.cancel((args as { requestId: string }).requestId);
      if (command === "desktop:reviewer:export") {
        const { kind, roundId } = args as {
          kind: "review" | "trace";
          roundId?: string;
        };
        return roundId ? rounds.export(roundId, kind) : fixture.export(kind);
      }
      if (command === "desktop:reviewer:context")
        return { projectRoot: PROJECT_ROOT, project };
      if (command === "reviewer_rounds")
        return rounds.run((args as { action: ReviewRoundAction }).action);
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
      if (command === "plugin:fs|read_file") return pdfBytes();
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
    if (query.has("freeformReferences")) {
      const chat = useAgentChatStore.getState();
      const tab = chat.activeTabId ?? chat.createTab();
      chat._appendMessage(tab, {
        type: "user",
        uuid: "reviewer-freeform-question",
        message: {
          content: [{ type: "text", text: "What do the abstracts say?" }],
        },
      });
      chat._appendMessage(tab, {
        type: "assistant",
        uuid: "reviewer-freeform-references-first",
        message: {
          content: [
            {
              type: "text",
              text: 'The paper leaves the abstract as a placeholder. <ref file="paper.pdf" page="1">Your abstract here.</ref>',
            },
            {
              type: "tool_use",
              id: "read-supplement",
              name: "read_pdf",
              input: { file: "supplement.pdf", page: 1 },
            },
          ],
        },
      });
      chat._appendMessage(tab, {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "read-supplement",
              content: "Your abstract here.",
            },
          ],
        },
      });
      chat._appendMessage(tab, {
        type: "assistant",
        uuid: "reviewer-freeform-references-last",
        message: {
          content: [
            {
              type: "text",
              text: 'The supplement has the same placeholder. <ref file="supplement.pdf" page="1">Your abstract here.</ref> The main paper still needs an abstract. <ref file="paper.pdf" page="1">Your abstract here.</ref>',
            },
          ],
        },
      });
    }
    setReady(true);
    return () => {
      harness.invoke = previousInvoke;
    };
  }, []);
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <div className="h-screen w-screen">
        {ready ? (
          <ReviewerProjectScreen
            key={mount}
            reopenProject={async () => setMount((value) => value + 1)}
          />
        ) : (
          <div className="p-6">Welcome</div>
        )}
      </div>
    </ThemeProvider>
  );
}
