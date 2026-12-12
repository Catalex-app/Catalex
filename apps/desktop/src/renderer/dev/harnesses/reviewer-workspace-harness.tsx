import { useEffect, useState } from "react";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/sonner";
import { SolarModeEffect } from "@/components/settings/solar-mode-effect";
import { ReviewerProjectScreen } from "@/components/reviewer-project";
import { useAgentEvents } from "@/hooks/use-agent-events";
import {
  restoreProjectChats,
  subscribeProjectChats,
} from "@/lib/project-chat-lifecycle";
import {
  useAgentChatStore,
  type SharedSessionPayload,
} from "@/stores/agent-chat-store";
import { useAgentReviewQueueStore } from "@/stores/agent-review-queue-store";
import { useDocumentStore } from "@/stores/document-store";
import { useProposedChangesStore } from "@/stores/proposed-changes-store";
import { useSettingsStore } from "@/stores/settings-store";
import { browserHarness } from "@/lib/desktop/bridge";
import { emit } from "@/lib/desktop/event";
import { ensureDesktopBrowserMocks } from "../desktop-browser-mocks";
import type {
  ReviewerProject,
  ReviewRoundAction,
  ReviewRoundSwitch,
} from "@/lib/reviewer-project";
import type { ConflictFile } from "@/lib/git-conflicts";
import {
  sameWorkspaceProject,
  workspaceProjectKey,
  type AgentMergeSegment,
  type AgentWorkspaceDecision,
  type AgentWorkspaceMode,
  type AgentWorkspacePreview,
  type AgentWorkspaceSession,
} from "@/lib/agent-workspace";
import {
  isTextStage,
  reviewerStageFileName,
  reviewerStagePaths,
  REVIEW_STEPS,
  type ReviewAction,
  type ReviewStep,
} from "@/lib/reviewer-workflow";
import threeWayFixtures from "./agent-three-way-fixtures.json";
import {
  createReviewerWorkflowFixture,
  draftStageWording,
} from "./reviewer-workflow-fixture";
import { createReviewerRoundsFixture } from "./reviewer-rounds-fixture";

declare global {
  interface Window {
    __reviewerHarness?: ReturnType<typeof createReviewerWorkflowFixture>;
    __reviewerRoundHarness?: {
      enqueueStageDraft: (options: {
        mode: AgentWorkspaceMode;
        owner?: ReviewStep;
        stages?: readonly ReviewStep[];
        outsideStageFiles?: readonly string[];
      }) => Promise<void>;
      failNextSwitch: () => void;
      setSwitchDelay: (ms: number) => void;
      holdNextReply: () => void;
      isHoldingReply: () => boolean;
      runtimeRequests: () => readonly {
        prompt: string;
        projectPath: string;
        reviewStage?: SharedSessionPayload["reviewStage"];
        model: string;
        permission: string;
      }[];
      savedChats: () => SharedSessionPayload[];
      gitStatusLoads: () => number;
      startGitOperation: () => Promise<void>;
    };
  }
}

const PROJECT_ROOT = "/tmp/reviewer-workspace-harness";
const roundProjectRoot = (id: string) =>
  `${PROJECT_ROOT}/reviews/${id}/project`;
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
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const demo = query.get("demo") === "all";
  const [draftDemo] = useState(() => {
    const draft = query.get("draft");
    if (!demo || !draft) return;
    if (draft === "freeDiscussion")
      return { owner: "freeDiscussion", stages: ["summary"] } as const;
    const stages = [...new Set(draft.split(",").map((step) => step.trim()))];
    if (
      stages.every((step): step is ReviewStep =>
        REVIEW_STEPS.some(({ id }) => id === step && isTextStage(id)),
      )
    )
      return { owner: stages[0], stages };
  });
  useAgentEvents();
  useEffect(() => {
    ensureDesktopBrowserMocks();
    const harness = browserHarness()!;
    const previousInvoke = harness.invoke;
    const choosing = query.has("choose");
    const pdfCount = choosing ? query.get("pdfs") : null;
    const sessionsKey = (root: string) => `reviewer-harness-sessions:${root}`;
    const roundChats = (root: string): SharedSessionPayload[] =>
      JSON.parse(localStorage.getItem(sessionsKey(root)) ?? "[]");
    const fixture = createReviewerWorkflowFixture({
      demo,
      savedChats: (roundId) => roundChats(roundProjectRoot(roundId)),
      pendingStages: (roundId) => {
        const key = workspaceProjectKey({
          projectRoot: roundProjectRoot(roundId),
          projectRole: "reviewer",
        })!;
        return (
          useProposedChangesStore.getState().changesByProject[key] ?? []
        ).flatMap((change) =>
          reviewerStagePaths(change).map(({ step }) => step),
        );
      },
    });
    window.__reviewerHarness = fixture;
    // `?many` reviews thirty long-named files, to check lists that overflow.
    const many = query.has("many")
      ? Array.from(
          { length: 30 },
          (_, index) =>
            `supplementary/extra_ablations_router_sparsity_sweep_and_seed_variance_v${index + 1}.pdf`,
        )
      : [];
    const workflow = fixture.load();
    if (demo && query.has("stagePreview")) {
      const summary = workflow.steps.find(({ id }) => id === "summary")!;
      summary.text = `## Evaluation summary\n\n${summary.text}\n\n- **Strength:** multiple datasets\n- **Question:** cost per document`;
      fixture.replace(workflow);
    }
    let stageExternalChange = query.has("stageExternalChange");
    const { reviewerProjectId, reviewId } = workflow;
    if (draftDemo) {
      const projectRoot = roundProjectRoot(reviewId);
      const round = { projectRoot, projectRole: "reviewer" } as const;
      useAgentReviewQueueStore.setState(({ entries }) => ({
        entries: entries.filter(
          ({ session }) => !sameWorkspaceProject(session, round),
        ),
      }));
      useProposedChangesStore
        .getState()
        .clearWorkspaceReview(projectRoot, round.projectRole);
      const viewingStep = query.has("draftChat") ? draftDemo.owner : "summary";
      if (workflow.viewingStep !== viewingStep)
        fixture.replace({ ...workflow, viewingStep });
    }
    const initialSessionsKey = sessionsKey(roundProjectRoot(reviewId));
    if (demo && !localStorage.getItem(initialSessionsKey))
      localStorage.setItem(
        initialSessionsKey,
        JSON.stringify(fixture.demoChats),
      );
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
    const heldReplies = new Set<string>();
    const workspaces = new Map<string, AgentWorkspaceSession>();
    const runtimeRequests: ReturnType<
      NonNullable<Window["__reviewerRoundHarness"]>["runtimeRequests"]
    >[number][] = [];
    const activeRoundRoot = () => roundProjectRoot(project.review.id);
    let gitStatusLoads = 0;
    window.__reviewerRoundHarness = {
      enqueueStageDraft: async ({
        mode,
        owner,
        stages = ["summary"],
        outsideStageFiles = [],
      }) => {
        const invoke = harness.invoke;
        const projectRoot = activeRoundRoot();
        const workflow = fixture.load();
        const { reviewId, steps } = workflow;
        const [scenario] = threeWayFixtures;
        const conflict = stages.includes("summary") && query.has("conflict");
        const chunks = stages.includes("summary") && query.has("chunks");
        if (conflict || chunks) {
          steps.find(({ id }) => id === "summary")!.text = conflict
            ? scenario.current
            : scenario.base;
          fixture.replace(workflow);
        }
        const firstLine = "This wording came from the agent draft.";
        const pending = new Map<
          string,
          {
            step?: ReviewStep;
            original: string;
            proposed: string;
            revision: number;
          }
        >(
          stages.map((step) => {
            const original = steps.find(({ id }) => id === step)!.text;
            let proposed =
              step !== "summary"
                ? draftStageWording(step, original)
                : owner
                  ? `${firstLine}\nThe evaluation cost is unclear.`
                  : firstLine;
            if (step === "summary" && conflict) proposed = scenario.agent;
            if (step === "summary" && chunks)
              proposed = scenario.base
                .replace("one clinic.", "three clinics.")
                .replace("once per day.", "twice per day.")
                .replace("Estimator: mean.", "Estimator: median.");
            if (proposed === original)
              proposed += "\nReport the time per document.";
            return [
              reviewerStageFileName(step),
              { step, original, proposed, revision: 1 },
            ];
          }),
        );
        for (const path of outsideStageFiles)
          pending.set(path, {
            original: "",
            proposed: "Outside the review.",
            revision: 1,
          });
        const chat = useAgentChatStore.getState();
        const preferredTab = owner && chat.reviewStageSelections[owner];
        const ownerTabs = chat.tabs.filter(
          ({ reviewStage, archived }) =>
            owner && reviewStage === owner && !archived,
        );
        let ownerTab: (typeof ownerTabs)[number] | undefined =
          ownerTabs.find(({ id }) => id === chat.activeTabId) ??
          ownerTabs.find(({ id }) => id === preferredTab) ??
          ownerTabs[0];
        if (owner && !ownerTab) {
          const id = chat.createTab(owner);
          ownerTab = useAgentChatStore
            .getState()
            .tabs.find((tab) => tab.id === id);
          chat.setActiveTab(chat.activeTabId);
        }
        const waiting = query.has("waiting") && owner === "freeDiscussion";
        const session: AgentWorkspaceSession = {
          version: 2,
          sessionId: waiting
            ? "composition-waiting-draft"
            : "composition-stage-draft",
          projectRoot,
          projectRole: "reviewer",
          tabId: ownerTab?.id ?? "composition-stage-chat",
          sharedSessionId: ownerTab?.sharedSessionId,
          mode,
          status: "review",
          createdAt: 1,
          updatedAt: 1,
          candidateRoot: `${projectRoot}/../agent-workspaces/${waiting ? "waiting" : "fixture"}/candidate`,
          warnings: [],
        };
        const summaryPath = reviewerStageFileName("summary");
        const preview = (): AgentWorkspacePreview => {
          const overlaps = conflict && pending.has(summaryPath);
          const mergedContents = Object.fromEntries(
            Array.from(pending, ([path, { proposed }]) => [path, proposed]),
          );
          if (overlaps) delete mergedContents[summaryPath];
          return {
            session,
            sourceRevision: "fixture-preview",
            conflicts: overlaps
              ? [
                  {
                    changeId: summaryPath,
                    filePath: summaryPath,
                    reason: "Overlapping edits",
                  },
                ]
              : [],
            conflictContents: overlaps
              ? { [summaryPath]: scenario.segments as AgentMergeSegment[] }
              : undefined,
            changes: Array.from(
              pending,
              ([path, { original, proposed, revision }]) => ({
                id: path,
                filePath: path,
                kind: "modified",
                oldFilePath: path,
                newFilePath: path,
                oldContent:
                  overlaps && path === summaryPath ? scenario.base : original,
                newContent: proposed,
                binary: false,
                sourceChanged: overlaps && path === summaryPath,
                proposalRevision: String(revision),
                sourceAbsolutePath: `${projectRoot}/${path}`,
                candidateAbsolutePath: `${session.candidateRoot}/${path}`,
              }),
            ),
            mergedContents,
            currentContents: Object.fromEntries(
              Array.from(pending, ([path, { original }]) => [path, original]),
            ),
          };
        };
        let open = true;
        let refinements = 0;
        let failApply = query.has("applyError");
        harness.invoke = async (command, args, options) => {
          const workspaceArgs = args as
            | Partial<Pick<AgentWorkspaceSession, "projectRoot" | "sessionId">>
            | undefined;
          const sameRound = workspaceArgs?.projectRoot === projectRoot;
          if (command === "list_agent_workspaces" && sameRound) {
            const earlier = waiting
              ? ((await invoke(
                  command,
                  args,
                  options,
                )) as AgentWorkspaceSession[])
              : [];
            return open ? [...earlier, session] : earlier;
          }
          if (command === "plugin:fs|write_text_file" && open) {
            const headers = options?.headers as { path?: string } | undefined;
            const path = decodeURIComponent(headers?.path ?? "");
            const name = path.slice(session.candidateRoot.length + 1);
            const change = path.startsWith(`${session.candidateRoot}/`)
              ? pending.get(name)
              : undefined;
            if (change) {
              change.proposed = new TextDecoder().decode(args as Uint8Array);
              change.revision++;
              return;
            }
          }
          if (!open || workspaceArgs?.sessionId !== session.sessionId)
            return invoke(command, args, options);
          if (command === "preview_agent_workspace") return preview();
          if (command === "resume_agent_workspace")
            return { ...session, status: "active" };
          if (command === "reconcile_agent_workspace") {
            if (owner) {
              refinements++;
              const change =
                pending.get(reviewerStageFileName(owner)) ??
                pending.values().next().value;
              if (change) {
                change.revision++;
                change.proposed = `${change.proposed.replace(/\nRefinement \d+: Report the time per document\.$/, "")}\nRefinement ${refinements}: Report the time per document.`;
              }
            }
            return preview();
          }
          if (command === "discard_agent_workspace") {
            open = false;
            return;
          }
          if (command === "apply_agent_workspace") {
            if (failApply) {
              failApply = false;
              throw new Error("Fixture could not write the stage file.");
            }
            const { decisions } = args as {
              decisions: AgentWorkspaceDecision[];
            };
            const updated = fixture.load();
            if (updated.reviewId !== reviewId) throw new Error("Wrong round");
            const changedPaths: string[] = [];
            for (const {
              changeId,
              accept,
              content,
              resolvedConflict,
            } of decisions) {
              const change = pending.get(changeId);
              if (!change) continue;
              if (accept) {
                if (!change.step)
                  throw new Error("An off-stage change was accepted.");
                if (conflict && change.step === "summary" && !resolvedConflict)
                  throw new Error("Expected a resolved conflict decision.");
                updated.steps.find(({ id }) => id === change.step)!.text =
                  content ?? change.proposed;
                changedPaths.push(changeId);
              }
              pending.delete(changeId);
            }
            if (changedPaths.length) fixture.replace(updated);
            return {
              applied: true,
              changedPaths,
              conflicts: [],
              remainingPreview: pending.size ? preview() : undefined,
            };
          }
          return invoke(command, args, options);
        };
        if (owner) {
          if (!ownerTab) throw new Error(`Missing fixture chat for ${owner}`);
          chat._setAgentWorkspace(ownerTab.id, session);
        }
        await useAgentReviewQueueStore.getState().enqueue(session);
      },
      failNextSwitch: () => {
        failSwitch = true;
      },
      setSwitchDelay: (ms) => {
        switchDelay = ms;
      },
      holdNextReply: () => {
        holdReply = true;
      },
      isHoldingReply: () => heldReplies.size > 0,
      runtimeRequests: () => runtimeRequests,
      savedChats: () => roundChats(activeRoundRoot()),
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
      if (command === "list_codex_models" && query.has("nano-models")) {
        const models = await previousInvoke(command, args, options);
        if (Array.isArray(models) && models.length)
          return ["gpt-5.4", "gpt-5.4-mini"].map((model, index) => ({
            ...models[0],
            model,
            display_name: index === 0 ? "GPT-5.4" : "GPT-5.4 Mini",
            description: `Reviewer harness model ${index + 1}`,
            is_default: index === 0,
          }));
      }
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
        if (stageExternalChange && action.type === "setStageText") {
          stageExternalChange = false;
          const current = fixture.load();
          current.steps.find(({ id }) => id === action.step)!.text =
            "This wording was saved on disk.";
          fixture.replace(current);
        }
        return fixture.update(expectedRevision, action);
      }
      if (command === "reviewer_agent_sync_papers") return;
      if (command === "desktop:project:context")
        return {
          projectRoot: PROJECT_ROOT,
          agentProjectRoot: activeRoundRoot(),
          role: "reviewer",
        };
      if (command === "check_antigravity_status")
        return {
          installed: true,
          models: [{ value: "gemini-pro", label: "Gemini Pro" }],
        };
      if (command === "prepare_agent_workspace") {
        const { tabId, projectRoot, mode } = args as Pick<
          AgentWorkspaceSession,
          "tabId" | "projectRoot" | "mode"
        >;
        const sessionId = crypto.randomUUID();
        const session: AgentWorkspaceSession = {
          version: 2,
          sessionId,
          projectRoot,
          tabId,
          mode,
          status: "active",
          createdAt: 1,
          updatedAt: 1,
          sourceCommit: "fixture-source",
          baselineCommit: "fixture-baseline",
          candidateRoot: `${PROJECT_ROOT}/reviews/${project.review.id}/agent-workspaces/${sessionId}/candidate`,
          warnings: [],
        };
        workspaces.set(sessionId, session);
        return session;
      }
      if (command === "reconcile_agent_workspace") {
        const { sessionId } = args as { sessionId: string };
        return { session: workspaces.get(sessionId), changes: [] };
      }
      if (command === "list_agent_workspaces") return [];
      if (command === "discard_agent_workspace") {
        workspaces.delete((args as { sessionId: string }).sessionId);
        return;
      }
      if (command === "execute_codex_code" || command === "resume_codex_code") {
        const { prompt, projectPath, tabId, model, permission } = args as {
          prompt: string;
          projectPath: string;
          tabId: string;
          model: string;
          permission: string;
        };
        const reviewStage = useAgentChatStore
          .getState()
          .tabs.find((tab) => tab.id === tabId)?.reviewStage;
        runtimeRequests.push({
          prompt,
          projectPath,
          reviewStage,
          model,
          permission,
        });
        if (holdReply) {
          holdReply = false;
          heldReplies.add(tabId);
          return;
        }
        setTimeout(async () => {
          await emit("codex-output", {
            tab_id: tabId,
            data: JSON.stringify({
              type: "thread.started",
              thread_id: `reviewer-${tabId}`,
            }),
          });
          const reference = query.has("missingReference")
            ? '<ref file="paper.pdf" page="4">An invented passage about five observatories.</ref>'
            : '<ref file="paper.pdf" page="1">Your abstract here.</ref>';
          const repeatedReferences = query.has("repeatedReference")
            ? ` The supplement also leaves the abstract as a placeholder. <ref file="supplement.pdf" page="1">Your abstract here.</ref> The main paper still needs an abstract. ${reference}`
            : "";
          const unlocatedReference = query.has("unlocatedSource")
            ? ' <ref file="paper.pdf" page="1">A passage without matching glyphs.</ref>'
            : "";
          const response =
            reviewStage === "freeDiscussion"
              ? "The paper compares the method across several datasets."
              : "The point is clear. Consider making the reasoning more specific.";
          await emit("codex-final", {
            tab_id: tabId,
            data: `${response} ${reference}${repeatedReferences}${unlocatedReference}`,
          });
          await emit("codex-complete", { tab_id: tabId, success: true });
        }, 100);
        return;
      }
      if (command === "cancel_codex_execution") {
        const { tabId } = args as { tabId: string };
        if (heldReplies.delete(tabId))
          await emit("codex-complete", { tab_id: tabId, success: false });
        return;
      }
      if (command === "desktop:chat:sync-shared") {
        const { projectRoot, tabId, sharedSessionId } = args as {
          projectRoot: string;
          tabId: string;
          sharedSessionId: string;
        };
        const chat = useAgentChatStore.getState();
        const tab = chat.tabs.find((item) => item.id === tabId)!;
        const messages = await previousInvoke("desktop:chat:messages", {
          projectRoot,
          tabId,
          start: 0,
          limit: Number.MAX_SAFE_INTEGER,
        });
        return harness.invoke("save_shared_session", {
          projectPath: projectRoot,
          sharedSessionId,
          title: tab.title,
          reviewStage: tab.reviewStage,
          lastProvider: tab.provider,
          lastCodexModel: chat.selectedCodexModel,
          messages,
        });
      }
      if (command === "save_shared_session") {
        const input = args as {
          projectPath: string;
          sharedSessionId?: string;
          title: string;
          reviewStage?: SharedSessionPayload["reviewStage"];
          lastProvider: string;
          lastCodexModel?: string;
          messages: SharedSessionPayload["messages"];
        };
        const session: SharedSessionPayload = {
          shared_session_id: input.sharedSessionId ?? crypto.randomUUID(),
          title: input.title,
          reviewStage: input.reviewStage,
          last_provider: input.lastProvider,
          last_codex_model: input.lastCodexModel,
          last_modified: Math.floor(Date.now() / 1000),
          messages: structuredClone(input.messages),
        };
        localStorage.setItem(
          sessionsKey(input.projectPath),
          JSON.stringify([
            ...roundChats(input.projectPath).filter(
              (chat) => chat.shared_session_id !== session.shared_session_id,
            ),
            session,
          ]),
        );
        return session;
      }
      if (
        command === "list_shared_sessions" ||
        command === "load_shared_session"
      ) {
        const { projectPath, sharedSessionId } = args as {
          projectPath: string;
          sharedSessionId?: string;
        };
        const sessions = roundChats(projectPath);
        return command === "list_shared_sessions"
          ? sessions.map(({ messages: _, ...session }) => session)
          : sessions.find((chat) => chat.shared_session_id === sharedSessionId);
      }
      if (command === "desktop:reviewer:export") {
        const { kind, roundId } = args as {
          kind: "review" | "trace";
          roundId?: string;
        };
        return roundId ? rounds.export(roundId, kind) : fixture.export(kind);
      }
      if (command === "desktop:reviewer:context")
        return {
          projectRoot: PROJECT_ROOT,
          agentProjectRoot: activeRoundRoot(),
          project: structuredClone(project),
        };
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
      agentProjectRoot: activeRoundRoot(),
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
    useSettingsStore.setState((settings) => ({
      defaultAgent: "codex",
      enabledProviders: {
        ...settings.enabledProviders,
        antigravity:
          query.has("antigravity") || settings.enabledProviders.antigravity,
      },
      reviewerAgentPrompt: "Use the reviewer’s instructions.",
    }));
    const unsubscribe = subscribeProjectChats(console.error);
    let cancelled = false;
    void (async () => {
      if (demo) {
        const earlier = rounds
          .run({ type: "list" })
          ?.find(({ name }) => name === "Earlier round");
        if (earlier) {
          const chat = {
            ...useAgentChatStore.getState().tabs[0],
            title: "New Chat",
            provider: "codex",
            reviewStage: "freeDiscussion",
            draft: {
              input: "An earlier question about the evaluation.",
              pinnedContexts: [],
            },
          };
          await previousInvoke("desktop:chat:checkpoint-save", {
            projectRoot: roundProjectRoot(earlier.id),
            snapshot: { version: 1, tabs: [chat], activeTabId: chat.id },
          });
        }
      }
      await restoreProjectChats(activeRoundRoot());
      if (!cancelled) setReady(true);
    })();
    return () => {
      cancelled = true;
      unsubscribe();
      harness.invoke = previousInvoke;
    };
  }, [demo, draftDemo, query]);
  useEffect(() => {
    if (ready && draftDemo) {
      const harness = window.__reviewerRoundHarness!;
      const outsideStageFiles = query.get("outsideStages")?.split(",");
      void harness
        .enqueueStageDraft({ ...draftDemo, mode: "ask", outsideStageFiles })
        .then(() => {
          if (query.has("draftChat"))
            useAgentChatStore.getState().requestDrawerOpen();
          if (query.has("waiting"))
            return harness.enqueueStageDraft({
              owner: "freeDiscussion",
              mode: "ask",
            });
        });
    }
  }, [ready, draftDemo, query]);
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <SolarModeEffect />
      <Toaster />
      <div className="h-screen w-screen">
        {ready ? <ReviewerProjectScreen /> : <div className="p-6">Welcome</div>}
      </div>
    </ThemeProvider>
  );
}
