import { useEffect, useState } from "react";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/sonner";
import { ReviewerProjectScreen } from "@/components/reviewer-project";
import { useDocumentStore } from "@/stores/document-store";
import { browserHarness } from "@/lib/desktop/bridge";
import { emit } from "@/lib/desktop/event";
import { ensureDesktopBrowserMocks } from "../desktop-browser-mocks";
import type {
  ReviewerProject,
  ReviewRoundAction,
  ReviewRoundSwitch,
} from "@/lib/reviewer-project";
import type { ConflictFile } from "@/lib/git-conflicts";
import type { AgentMergeSegment } from "@/lib/agent-workspace";
import type { ReviewAction } from "@/lib/reviewer-workflow";
import threeWayFixtures from "./agent-three-way-fixtures.json";
import { createReviewerWorkflowFixture } from "./reviewer-workflow-fixture";
import { createReviewerRoundsFixture } from "./reviewer-rounds-fixture";

declare global {
  interface Window {
    __reviewerHarness?: ReturnType<typeof createReviewerWorkflowFixture>;
    __reviewerRoundHarness?: {
      failNextSwitch: () => void;
      setSwitchDelay: (ms: number) => void;
      holdNextReply: () => void;
      isHoldingReply: () => boolean;
      gitStatusLoads: () => number;
      startGitOperation: () => Promise<void>;
    };
  }
}

const PROJECT_ROOT = "/tmp/reviewer-workspace-harness";
const PDF_EXAMPLES = {
  ancestor: { name: "letter-formal", size: 135428 },
  current: { name: "paper-standard", size: 73340 },
  incoming: { name: "book-standard", size: 77079 },
};
type ConflictChoice = keyof typeof PDF_EXAMPLES;

function createReviewerTextConflicts() {
  const [interleaved, partialOverlap] = threeWayFixtures;
  const notesSegments = interleaved.segments as AgentMergeSegment[];
  const [, estimator] = notesSegments.filter(
    (segment) => segment.kind === "conflict",
  );

  return [
    {
      path: "notes.md",
      base: interleaved.base,
      current: interleaved.current,
      // In this variant only the current branch changes the estimator.
      incoming: interleaved.agent.replace(estimator.agent, estimator.ancestor),
      segments: notesSegments.map(
        (segment): AgentMergeSegment =>
          segment === estimator
            ? { kind: "resolved", content: estimator.current }
            : segment,
      ),
    },
    {
      path: "review-draft.md",
      base: partialOverlap.base,
      current: partialOverlap.current,
      incoming: partialOverlap.agent,
      segments: partialOverlap.segments as AgentMergeSegment[],
    },
  ].map(({ path, base, current, incoming, segments }) => {
    const side = (text: string) => ({
      path,
      text,
      binary: false,
      size: new TextEncoder().encode(text).length,
      preview_url: null,
      supported: true,
    });
    const file: ConflictFile = {
      path,
      document_path: path,
      version: `reviewer-text-${path}-v1`,
      ancestor: side(base),
      current: side(current),
      incoming: side(incoming),
    };
    return [path, { file, current, segments }] as const;
  });
}

/** Uses the production shell and PDF renderer with only filesystem/IPC fixtures. */
export function ReviewerWorkspaceHarness() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    ensureDesktopBrowserMocks();
    const harness = browserHarness()!;
    const previousInvoke = harness.invoke;
    const query = new URLSearchParams(window.location.search);
    const choosing = query.has("choose");
    const pdfCount = choosing ? query.get("pdfs") : null;
    const demo = query.get("demo") === "all";
    const fixture = createReviewerWorkflowFixture({ demo });
    window.__reviewerHarness = fixture;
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
      },
      reviewFiles: {
        revision: 0,
        paths: choosing ? [] : ["paper.pdf", ...many],
      },
    };
    const rounds = createReviewerRoundsFixture(project, fixture, demo);
    let failSwitch = false;
    let switchDelay = 0;
    let holdReply = false;
    let releaseReply: (() => void) | undefined;
    let gitStatusLoads = 0;
    window.__reviewerRoundHarness = {
      failNextSwitch: () => {
        failSwitch = true;
      },
      setSwitchDelay: (ms) => {
        switchDelay = ms;
      },
      holdNextReply: () => {
        holdReply = true;
      },
      isHoldingReply: () => !!releaseReply,
      gitStatusLoads: () => gitStatusLoads,
      startGitOperation: async () => {
        operationActive = true;
        await emit("project-files-changed", {
          projectRoot: PROJECT_ROOT,
          rescan: true,
          paths: [],
        });
      },
    };
    const git = query.get("git");
    const operation = query.has("rebase") ? "rebase" : "merge";
    const textConflict = git === "text-conflict";
    const textFiles = new Map(
      textConflict ? createReviewerTextConflicts() : [],
    );
    let operationActive = git === "conflict" || textConflict;
    let removedFiles: string[] = [];
    const conflictPaths = textConflict
      ? [...textFiles.keys()]
      : ["notes.md", "appendix.md", "paper.pdf"];
    const projectFiles = [
      ...(pdfCount === "none" ? [] : ["paper.pdf"]),
      ...(pdfCount === "one" || pdfCount === "none"
        ? []
        : ["supplement.pdf", "proofs.pdf", ...many]),
      "notes.md",
      "appendix.md",
      ...(textConflict ? ["review-draft.md"] : []),
    ];
    let conflicts: ConflictFile[] =
      git === "conflict" || git === "external"
        ? conflictPaths.map((path) => {
            const binary = path.endsWith(".pdf");
            const side = (label: string, choice: ConflictChoice) => ({
              path,
              binary,
              size: binary ? PDF_EXAMPLES[choice].size : 100,
              text: binary ? null : `# ${label} ${path}\n`,
              preview_url: null,
              supported: true,
            });
            return {
              path,
              document_path: path,
              version: path,
              ancestor:
                path === "appendix.md" ? null : side("Starting", "ancestor"),
              current: side("Current", "current"),
              incoming: side("Incoming", "incoming"),
            };
          })
        : [...textFiles.values()].map(({ file }) => file);
    const resolvedText = new Map<string, string>();
    let paperExample = query.has("multipage")
      ? "book-standard"
      : "paper-standard";
    const pdfBytes = async (example: string) => {
      const response = await fetch(`/examples/${example}/main.pdf`);
      if (!response.ok) throw new Error("Could not read the example PDF");
      return new Uint8Array(await response.arrayBuffer());
    };
    harness.invoke = async (command, args, options) => {
      if (command === "git_panel_status") gitStatusLoads++;
      if (command === "plugin:path|join")
        return (args as { paths: string[] }).paths.join("/");
      const expectedReviewId = (
        args as { expectedReviewId?: string } | undefined
      )?.expectedReviewId;
      if (
        (command.startsWith("reviewer_") ||
          command === "desktop:reviewer:export") &&
        expectedReviewId !== project.review.id
      )
        throw new Error("The active review round has changed");
      const gitArgs = args as {
        filePath?: string;
        expectedVersion?: string;
        choice?: ConflictChoice;
        path?: string;
        content?: string;
      };
      if (command === "git_panel_status")
        return {
          repo_found: !!git,
          branch: git ? "main" : null,
          upstream_branch: git ? "origin/main" : null,
          ahead: git === "push" ? 1 : 0,
          behind: 0,
          staged: operationActive ? conflictPaths.length - conflicts.length : 0,
          unstaged: git === "ready" ? 1 : 0,
          untracked: 0,
          conflicted: operationActive ? conflicts.length : 0,
          operation: operationActive ? operation : null,
          can_push: git === "push",
        };
      if (command === "git_panel_changed_files")
        return operationActive
          ? conflictPaths.map((path) => {
              const conflicted = conflicts.some((file) => file.path === path);
              return {
                path,
                staged: !conflicted,
                unstaged: conflicted,
                conflicted,
              };
            })
          : git === "ready"
            ? [{ path: "notes.md", unstaged: true }]
            : [];
      if (command === "git_worktree_file_line_stats")
        return git ? [{ file_path: "notes.md", added: 3, deleted: 1 }] : [];
      if (command === "git_ignored_paths") return [];
      if (command === "git_panel_conflicts")
        return {
          files: operationActive ? conflicts : [],
          rebasing: operationActive && operation === "rebase",
        };
      if (command === "git_panel_conflict_file_bytes") {
        const file = conflicts.find((entry) => entry.path === gitArgs.filePath);
        const { choice, expectedVersion } = gitArgs;
        if (
          !operationActive ||
          !choice ||
          !file?.[choice] ||
          file.version !== expectedVersion
        )
          throw new Error("The conflict changed. Refresh conflicts.");
        const bytes = await pdfBytes(PDF_EXAMPLES[choice].name);
        return btoa(
          Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""),
        );
      }
      if (command === "git_conflict_file_content") {
        const file = conflicts.find((entry) => entry.path === gitArgs.filePath);
        const textFile = file && textFiles.get(file.path);
        if (textFile) {
          // As in the Author demo, keep compatible edits in both editor panes.
          const content = (side: "current" | "agent") =>
            textFile.segments
              .map((segment) =>
                segment.kind === "resolved" ? segment.content : segment[side],
              )
              .join("");
          return {
            conflicted: true,
            version: textFile.file.version,
            ancestor_content: textFile.file.ancestor?.text,
            current_content: content("current"),
            incoming_content: content("agent"),
            conflict_contents: textFile.segments,
          };
        }
        return {
          conflicted: !!file,
          version: file?.version,
          ancestor_content: file?.ancestor?.text,
          current_content: file?.current?.text ?? null,
          incoming_content: file?.incoming?.text ?? null,
        };
      }
      if (command === "git_panel_abort_operation" && operationActive) {
        operationActive = false;
        conflicts = [];
        return { success: true, message: "Git operation aborted" };
      }
      if (
        command === "git_panel_resolve_conflict" ||
        command === "git_panel_resolve_conflict_side"
      ) {
        const file = conflicts.find((entry) => entry.path === gitArgs.filePath);
        if (!file || file.version !== gitArgs.expectedVersion)
          throw new Error("The conflict changed. Refresh conflicts.");
        const side =
          gitArgs.choice === "incoming" ? file.incoming : file.current;
        const content = gitArgs.content ?? side?.text;
        if (typeof content === "string") resolvedText.set(file.path, content);
        if (file.path === "paper.pdf" && gitArgs.choice)
          paperExample = PDF_EXAMPLES[gitArgs.choice].name;
        conflicts = conflicts.filter((entry) => entry !== file);
        return { success: true };
      }
      if (
        operationActive &&
        command ===
          (operation === "merge"
            ? "git_panel_commit_selected"
            : "git_panel_continue_rebase")
      ) {
        if (conflicts.length) throw new Error("Resolve all conflicts first.");
        operationActive = false;
        removedFiles = query.get("removeAfterMerge")?.split(",") ?? [];
        return {
          success: true,
          message:
            operation === "merge" ? "Merge committed" : "Rebase continued",
        };
      }
      if (
        command === "plugin:fs|read_text_file" &&
        gitArgs.path?.startsWith(`${PROJECT_ROOT}/`)
      ) {
        const content = resolvedText.get(
          gitArgs.path.slice(PROJECT_ROOT.length + 1),
        );
        if (content !== undefined)
          return Array.from(new TextEncoder().encode(content));
      }
      if (
        (choosing ||
          git === "conflict" ||
          git === "external" ||
          textConflict) &&
        command === "plugin:fs|read_dir" &&
        gitArgs.path === PROJECT_ROOT
      )
        return projectFiles
          .filter((name) => !removedFiles.includes(name))
          .map((name) => ({
            name,
            isFile: true,
            isDirectory: false,
            isSymlink: false,
          }));
      if (pdfCount === "none" && command === "plugin:dialog|open")
        return ["/tmp/imported.pdf"];
      if (pdfCount === "none" && command === "plugin:fs|copy_file") {
        const { toPath } = args as { toPath: string };
        projectFiles.push(toPath.slice(PROJECT_ROOT.length + 1));
        return;
      }
      if (git && command === "git_head_file_content")
        return { repo_found: true, head_content: "# Earlier notes\n" };
      if (command === "git_panel_pull_status")
        return { can_pull: false, behind: 0, behind_commits: [] };
      if (command === "git_panel_branches")
        return [
          { name: "main", is_current: true },
          { name: "revision", is_current: false },
        ];
      if (command === "git_panel_history")
        return [
          {
            hash: "564e49adba7d09dfce297319471f790de712049a",
            subject: "Import paper and supporting notes",
            author: "Alex Chen",
            refs: ["main", "origin/main"],
            is_head: true,
          },
        ];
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
      if (command === "reviewer_agent_start") {
        const reply = await fixture.agent(
          args as Parameters<typeof fixture.agent>[0],
        );
        if (holdReply) {
          holdReply = false;
          await new Promise<void>((resolve) => {
            releaseReply = resolve;
          });
          releaseReply = undefined;
        }
        return reply;
      }
      if (command === "reviewer_agent_cancel") {
        fixture.cancel((args as { requestId: string }).requestId);
        releaseReply?.();
        return;
      }
      if (command === "desktop:reviewer:export") {
        const { kind, roundId } = args as {
          kind: "review" | "trace";
          roundId?: string;
        };
        return roundId ? rounds.export(roundId, kind) : fixture.export(kind);
      }
      if (command === "desktop:reviewer:context")
        return { projectRoot: PROJECT_ROOT, project: structuredClone(project) };
      if (command === "desktop:reviewer:switch-round") {
        if (switchDelay)
          await new Promise((resolve) => setTimeout(resolve, switchDelay));
        if (failSwitch) {
          failSwitch = false;
          throw new Error("Fixture could not switch rounds.");
        }
        const { action, expectedReviewId } = args as {
          action: ReviewRoundSwitch;
          expectedReviewId: string;
        };
        return rounds.switchRound(action, expectedReviewId);
      }
      if (command === "reviewer_rounds")
        return rounds.run((args as { action: ReviewRoundAction }).action);
      if (command === "set_review_files") {
        const { files } = args as { files: string[] };
        project.reviewFiles = {
          paths: files,
          revision: project.reviewFiles.revision + 1,
        };
        fixture.setMainPdf(files[0]);
        return structuredClone(project.reviewFiles);
      }
      if (command === "plugin:fs|exists") {
        const { path } = args as { path: string };
        if (path === PROJECT_ROOT) return true;
        if (path.startsWith(`${PROJECT_ROOT}/`))
          return useDocumentStore
            .getState()
            .files.some((file) => file.absolutePath === path);
      }
      if (command === "plugin:fs|read_file")
        return pdfBytes(
          gitArgs.path === `${PROJECT_ROOT}/paper.pdf`
            ? paperExample
            : "paper-standard",
        );
      if (command === "desktop:reviewer:leave") {
        setReady(false);
        return null;
      }
      return previousInvoke(command, args, options);
    };
    useDocumentStore.setState({
      projectRoot: PROJECT_ROOT,
      projectRole: "reviewer",
      files: projectFiles.map((name) => {
        const textFile = textFiles.get(name);
        return {
          id: name,
          name,
          relativePath: name,
          absolutePath: `${PROJECT_ROOT}/${name}`,
          type: name.endsWith(".pdf") ? "pdf" : "other",
          ...(textFile
            ? { content: textFile.current }
            : name === "notes.md"
              ? { content: "# Supporting notes\n\nA document with a preview." }
              : name === "appendix.md"
                ? { content: "# Appendix\n\nA second document with a preview." }
                : {}),
          isDirty: false,
        };
      }),
      folders: [],
      activeFileId: projectFiles[0],
      openFileIds: [projectFiles[0]],
      initialized: true,
    });
    setReady(true);
    return () => {
      harness.invoke = previousInvoke;
    };
  }, []);
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <Toaster />
      <div className="h-screen w-screen">
        {ready ? <ReviewerProjectScreen /> : <div className="p-6">Welcome</div>}
      </div>
    </ThemeProvider>
  );
}
