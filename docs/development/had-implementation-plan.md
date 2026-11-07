# HAD reviewer implementation goal

Tracking issue: Catalex-app/Catalex-tasks#343, under #340.
User direction: finish #342, then implement the complete HAD reviewer experience
inside #343. Scaffold and verify milestones here; do not create more subissues
or require approval between internal scaffolding steps.

## Completion

The user approved completion of #343 on 2026-11-03. The accepted baseline
includes the persistent HAD workflow, shared workspace/chat/PDF comment
components, same-renderer lifecycle and independent fixed-role project storage.
Final checks pass: 1,455 renderer tests, 123 Electron helper tests, 519 native
unit tests and 8 process tests (12 intentionally ignored), plus bridge/script
tests, types, branding/version checks and Biome CI. Actual Electron verifies
legacy role defaults, independent identities/storage, PDF comments, Home,
reload/crash recovery and full restart. Full HAD fixture workflow and sidebar
motion checks also passed during implementation. Production builds/packaging
remain at the parent completion gate.

The requested follow-up will refine reviewer cooperation around an editor for
internally stored review files and a chat drawer with mini/half modes. It belongs
in a separate issue; this completion does not implement that redesign.

## Outcome

A reviewer opens a project from Welcome in the current native window, selects
the main paper, and completes a human-led review with grounded AI assistance.
The workspace uses shared Catalex components: PDF left, guided conversation
right, and progress/discussion navigation above files in a far-right sidebar.
The shared project header keeps Home at the author-mode position and reserves
space for macOS traffic lights before the workspace tabs. Remove the separate
top-right Close project action and the redundant horizontal progress indicator.

Author and reviewer projects remain independent, including chats, annotations,
drafts and outputs for the same source folder. Application preferences are shared. One default
review has a stable UUID and primary PDF; supporting files do not change that
review identity. Preserve existing source files and saved author state.

## Fixed-role project registry refinement

Author and reviewer projects now have peer registry entries keyed by canonical
folder plus role, with independent project IDs and storage roots. Legacy missing
roles mean Author; new writes include explicit roles and invalid roles fail.
Welcome badges and opening actions share the same normalizer. Existing author
IDs, chats, comments, history and worktrees stay in place. Returning Home is
required before opening the other role; the other role is added as a separate
project. Last-opened files and recent entries remain role-specific.

Earlier nested reviewer data is promoted on demand to its original reviewer UUID
under `projects/<reviewer-project-id>`, with the same review IDs and all saved
files. A persisted promotion pointer makes interrupted moves retryable. Storage
inventory reports each role separately, and reviewer cleanup cannot clear author
recovery records.

Verification: all 1,455 renderer tests pass with bounded parallelism, all 123
Electron helper tests pass, and native verification passes 519 unit tests plus
8 process tests (12 intentionally ignored). Renderer/Electron TypeScript checks,
Biome CI and `git diff --check` pass. Actual Electron verifies a legacy registry
entry without a role, preservation of its author ID/data, independent reviewer
registry/storage, role badges and legacy recent-entry opening, same-window Home,
comment isolation, reload/crash recovery and full application restart. Welcome
and Storage role labels were visually inspected. Changes remain uncommitted.

## Findings and implementation boundaries

- #342 creates a new BrowserWindow per reviewer and gives it a persistent
  review-owned browser partition. That window creation causes the opening
  behavior the user reported; it is not merely a CSS transition.
- The current ReviewerProjectScreen is a temporary opener around PdfPreview.
  It does not yet compose the existing workspace panels/sidebar or HAD workflow.
- Shared pieces already include TrafficLightSafeHeader, WorkspacePanel,
  WorkspacePanelHeader, WorkspacePanelResizeHandle, ProjectSidebarPanel,
  PDF rendering/selection, chat presentation/composer primitives, and the
  installed-agent bridge. Reuse these and share missing header/tab pieces with
  the author workspace rather than maintaining two independent visual systems.
- ProjectSidebarPanel currently assumes a left sidebar. Extend its side/layout
  contract with a default preserving author behavior; right-sidebar resizing
  needs the opposite drag direction.
- Native reviewer contexts are registered by the host before project file loading;
  ordinary renderer arguments cannot select storage contexts. Keep this boundary.
- Updated direction: both roles use `openProject(path, role)` in the existing
  renderer. React unmounts Welcome and mounts the selected workspace. No child
  view, browser partition switch, or hidden Welcome document remains. Reviewer
  service/storage contexts stay separate, and author chat/history recovery is
  skipped during reviewer opening. Home flushes writes before resetting role.
- The original HAD reference is at Akutagawa1998/Human-AI-Deliberation,
  inspected commit 293e1c6f47b635f7f65322a9e3f457b1bb44ef85. Port its active
  step workflow semantics, rather than the older unused stage-manager model.
  Adapt them to Catalex's persistent native service and existing provider bridge;
  do not add the reference application's FastAPI server or separate API-key app.

## Milestones

### 1. Same-window lifecycle and shared workspace shell

- [x] Retain the native window ID/bounds while entering reviewer mode.
- [x] Preserve review-owned native storage while sharing the renderer and application settings.
- [x] Flush pending writes and release ownership correctly on Home, window close,
  renderer reload/crash, and full application shutdown.
- [x] Reuse the project header/Home controls, traffic-light spacing, tabs and
  workspace panel styling. Remove the bespoke title/Close project header.
- [x] Compose the PDF workspace on the left and a resizable sidebar on the right.
  Put files below the review-navigation area; no horizontal progress bar.
- [x] Verify that Home has the same rendered position as author mode and returns
  to Welcome without opening/closing a native window.

### 2. Persistent HAD state and navigation

- [x] Model ingestion/main-paper binding followed by Summary, Strong Points,
  Weak Points, Questions, Feedback, Assessment, and Review generation.
- [x] Persist separate current progression and viewed step/sub-point; revisiting
  prior work must not erase later work.
- [x] Represent each point's human text, AI response, discussion, evidence,
  resolution and final text explicitly. Model accepted, kept-original,
  auto-approved, AI-proposed, skipped and discarded cases where applicable.
- [x] Validate transitions natively with revision-checked atomic writes; preserve
  corrupt/unsupported state and surface errors rather than silently resetting it.
- [x] Record deliberation events and invalidate generated outputs when their
  source decisions change without discarding the historical conversation.

### 3. Paper evidence and PDF annotations

- [x] Read main-paper page text and locations using existing MuPDF infrastructure.
- [x] Persist PDF-native anchors (file/page/geometry/quote and document revision)
  so reviewing a PDF does not require LaTeX source mappings.
- [x] Reuse comment presentation/selection behavior through a reviewer adapter.
  Keep human annotations and AI evidence distinguishable and independently saved.
- [x] Link evidence to discussion points and navigate from citations to the PDF.
  Do not fabricate highlights when a quoted passage cannot be located.
- [x] Keep supporting-file viewing independent from main-paper identity and flag
  missing/changed paper data without silently attaching old evidence to new bytes.

### 4. Guided agent deliberation

- [x] Reuse Catalex's installed-agent integration, streaming, cancellation and
  saved-session infrastructure with explicit reviewer execution policy.
- [x] Create/navigate conversations through the selected HAD step/point; do not
  expose unrestricted author chat controls as a substitute for the workflow.
- [x] Implement Accept / Keep Original / Discuss. Preserve the human's original
  position unless they adopt the proposed change; discussion remains resumable.
- [x] Implement per-point input splitting, no-issue auto-approval, gap suggestions
  and paper-grounded question answering following the active HAD implementation.
- [x] Constrain capabilities to review-owned outputs and paper/evidence access.
  Preserve source protection and enforce capabilities below prompt text.
- [x] Require a reviewer action before sending paper content to a provider; handle
  unavailable providers, invalid responses, errors and interrupted turns visibly.
- [x] Keep overall judgments, acceptance recommendations and confidence scores
  under human control; agents must not fill them on the reviewer's behalf.

### 5. Human assessment and review outputs

- [x] Provide human-entered scores/rationales with configurable dimensions.
- [x] Generate an editable review from resolved/approved material, retaining
  kept-original positions and excluding discarded/unaccepted suggestions.
- [x] Generate a separate deliberation trace recording adopted suggestions,
  retained disagreements and decision provenance without inventing events.
- [x] Save both outputs and edits durably; export through explicit file selection
  without overwriting the source paper or automatically submitting externally.

## Verification and completion

- [x] Focused native/renderer tests cover transitions, stale writes, isolation,
  evidence anchors, revisiting prior work, cancellation, and output regeneration.
- [x] A deterministic rendered harness exercises actual product components and
  the full step/point navigation at desktop and narrower window sizes.
- [x] Real Electron checks verify unchanged native-window identity, shared header
  alignment, Home, view/sender routing, source protection and state restoration.
- [x] A scripted local provider fixture completes a full review without sending
  paper content to a paid/live provider; verify both outputs against decisions.
- [x] Run required project checks and affected author regressions. Run the sidebar
  motion/overlap suite if shared sidebar layout changes affect those surfaces.
- [x] Update reviewer-mode documentation to describe the final implemented flow.
- [x] Keep #343 in progress until the full outcome is
  implemented and verified. A static shell or passing storage tests is not HAD
  completion. Ask the completion/commit gate only for the finished subissue.

Production builds/packaging and parent completion remain governed by AGENTS.md;
do not bump versions, merge, push, tag or publish without the relevant approval.


## Verification record — 2026-11-02

The checks below describe the initial implementation, which is not complete:
user review identified missing shared chat/composer integration and disconnected
agent settings. #343 stays open/in progress during the approved redesign.
#342 was already completed in
`e7f7488`. No additional subissues were created.

- Repository Biome CI passed with the existing 13 warnings and 31 informational
  findings; renderer and Electron TypeScript checks passed.
- Full renderer suite: 1,431 tests passed. The final affected UI suite passed
  eight tests after discussion-draft/assessment refinements.
- Electron helper suite: 112 passed; bridge suite: 20 passed; script suite: 26
  passed. The updated development main/preload and bridge bundles were built.
- Final native suite: 505 unit and eight real-process tests passed, with 12
  intentionally ignored tests. Includes stale/corrupt state, human assessment,
  citations, provider process-tree cancellation, source-root spoof rejection,
  and denial of legacy author execution inside reviewer contexts.
- Actual Electron opening smoke passed same native-window identity/bounds,
  exact author/reviewer Home alignment, hidden-sender denial, human PDF note
  creation/highlights, reload, forced renderer-crash recovery, Home/reopen,
  full restart and author/reviewer data isolation.
- Actual Electron HAD smoke completed all steps using eight local provider
  fixture turns. Verified Accept/Keep Original/Discuss, LGTM, skipped suggestions,
  grounded citation navigation, cancellation, malformed-response handling,
  private unsent drafts, human scores, edited review/trace, both exports,
  source-export refusal, restart persistence and no automatic turn replay.
  A final guard-only Electron run rejected all 11 legacy author-agent routes
  and made zero provider calls.
- Existing author multi-window smoke passed. Sidebar animation/overlap harness
  passed all six tests after source edits stopped triggering hot reload.
- Product UI was exercised and screenshots inspected at desktop and 900-pixel
  widths. Native checks used a separate Vite server with hot reload disabled.

No live or paid provider request was used for verification. Packaging and full
production builds remain deferred to parent completion as required by AGENTS.md.

## Approved chat-panel redesign — 2026-11-02

Use the author-mode chat presentation and composer in the reviewer panel, with
the PDF on the left. HAD owns the structured workflow; shared agent components
own message rendering, input, model selection, connection status and streaming.
The assistant introduces each step, human submissions appear as user messages,
and relevant assistant responses expose Accept revision, Keep original and
Discuss. Preserve decisions, evidence links, drafts, assessment and outputs.

- [x] Reuse shared chat history and composer with a reviewer workflow adapter.
- [x] Share enabled providers, custom models and agent preferences across
  reviewer partitions without sharing author conversations or project state.
- [x] Use existing provider transports/configuration with reviewer capabilities
  and independent sessions; resolve model selections before requests.
- [x] Verify rendered conversations, decision actions and model controls.
- [x] Verify native settings synchronization, provider protocol behavior,
  cancellation and persistence, plus affected author regressions.

Earlier scripted-provider results do not prove installed-provider usability.
Keep fixture, installed metadata and live inference verification distinct.

### Redesign verification

- Shared author/reviewer chat messages, composer input and model picker were
  exercised visually at desktop and 900-pixel widths. HAD actions, retries,
  manual review, saved drafts, assessment and edited exports were checked.
- The full renderer suite passed 1,438 tests; subsequent affected chat and
  settings/Pi tests passed. Renderer and Electron typechecks passed; repository
  Biome CI passed with the existing 13 warnings and 31 informational findings.
- Electron helpers passed 115 tests. Native passed 509 unit and eight process
  tests (12 ignored); the subsequent privacy regression suite passed 10 tests.
  The shared Claude sidecar passed 20 tests.
- Actual Electron completed the final eight-turn scripted-provider workflow,
  including discovered-model resolution, decisions, cancellation, citations,
  exports and full restart. Opening/Home, reload/crash recovery, source
  protection and author/reviewer isolation passed again.
- Actual Electron agent-preference checks passed startup, live Settings changes,
  reload and restart. Pi configuration hydration now preserves selected models;
  only explicit connection-path changes clear the previous model choice.
- Author chat error recovery, input transfer and model-picker regression checks
  passed. Two stale model-test expectations were aligned with existing author
  Stop/Send controls and the existing transition behavior.
- Installed Claude model discovery and Codex connection/ephemeral-thread setup
  passed without inference. Local Pi 0.85.1 is below the existing adapter's
  supported version and remains unavailable; no global installation was changed.

No live inference or paid paper submission was used. Changes remain uncommitted;
#343 remains open/in progress for continued user review.

## Same-renderer project opening refinement

Author and reviewer now share project opening/closing through the document store.
The host changes only the active service/storage context; the renderer and native
window are retained. Reviewer role is reactive project state, restored from the
host after reload. Removed reviewer child views, browser partitions, static
preload role, and Welcome-hiding/drag-region workarounds. Author recovery and
chat saving remain confined to author mode; reviewer writes flush through the
shared exit gate. Native lifecycle checks cover role switching in one renderer.

## Shared reviewer PDF comments

Removed the Paper notes sidebar and its separate editor. Reviewers use the shared
PDF comment cards and toolbar bar with add/edit/save/cancel/delete/resolve,
counts/filtering/navigation, and ocean-blue/white presentation. UI draft/history
keys include the review ID. Existing reviewer evidence is imported once into a
review-owned instance of the existing PoloDB comment schema/transaction engine;
the original evidence.json is retained as backup. IDs and citation anchors remain
stable; deletion archives cited anchors. Author storage and colors are preserved.

## Follow-up #345: reviewer editor and chat drawer

The user selected an editor following the active HAD section/point, with Review
and Trace documents once generated. Following design discussion, the user chose
physical stage Markdown files under each review-ID folder. `workflow.json` owns
progress, point IDs, discussion and decisions, while stage files own original,
proposed and final wording. `assessment.json` owns human scores/rationales and
`review.md` / `trace.md` own generated outputs. Assessment remains an explicit
human form. Source manuscript buffers and author conversations are not used for
reviewer documents.

The shared Markdown editor now supports workspace chrome, the author formatting
commands/toolbar and statistics. The existing drawer has a controlled reviewer
adapter and an author adapter; geometry, resizing, drag behavior and display
controls remain shared. Reviewer supports Mini/Half only and stores presentation
preferences by review UUID. The right panel reserves the measured drawer area,
and the selected-point discussion follows the same document.

Get feedback submits the editor text. The drawer's Send submits discussion only;
new wording must be submitted before continuing discussion about it. AI wording
stays pending. Resolved points show final text until explicitly reopened; pending
human points retain their human wording when edited. Editor autosave preserves
focus when the first point ID is assigned. Review/trace edits also autosave and
flush on Home/close through the existing revision-checked workflow API.

Disk format 2 maps stable point IDs to checksummed UTF-8 ranges in the stage
documents. The existing frontend/provider model is hydrated by native storage.
A recoverable transaction commits all documents with workflow metadata; an
interrupted save finishes before any subsequent read. Per user direction, this
initial development change has no compatibility migration or backup mechanism.
Missing or externally changed files and conflicting recovery records fail
without silently overwriting data. Author storage is unchanged.

Verification for #345 passed 1,457 renderer tests and 30 browser checks covering
drawer geometry, author input transfer and Markdown settings. Renderer and
Electron typechecks passed. Repository Biome CI passed with the existing 13
warnings and 31 informational findings. Desktop and 900-pixel layouts were
inspected, including Mini/Half and visible proposal actions.

Actual Electron passed the eight-turn fixture-provider workflow, including
editor autosave without inference, first-save focus, explicit proposal decisions,
selected-point discussion, automatic following of new responses, drawer recovery,
output edits/exports and full restart. The separate opening/Home test passed
role isolation, PDF comments, reload/crash recovery and source protection. These
checks used a local provider fixture, not live inference. Production build and
packaging remain part of parent #340 completion.

The physical-document refinement passed all 525 native unit tests and eight
real-process tests (12 intentionally ignored), including per-stage/point wording,
Unicode/Markdown round trips, interrupted-save recovery, first-save recovery,
missing/externally changed documents, invalid references and conflicting review
transactions. The affected seven renderer tests, renderer/Electron typechecks,
Rust formatting and repository Biome CI passed. The actual Electron fixture
workflow also passed with on-disk assertions for stage text, scores, edited
review/trace files and unchanged content after full restart. The final Electron
opening/Home, PDF comments, reload/crash recovery, isolation and restart check
passed too. Its selection helper now scrolls the target PDF text into view before
selecting it; the previous helper could select an offscreen passage after comment
navigation and time out waiting for the selection toolbar. No compatibility
migration or backup path is included, as requested during initial development.

### Summary-first refinement

Summary now starts as an editor without a drawer or action/footer rows. The
header's Check summary action submits the human draft and opens the shared drawer
in Half mode; Mini uses the shared author single-row composer. The editor keeps
its full height under the floating drawer. A proposal is shown using the shared
editor merge presentation and Accept All / Reject All controls. Reviewers can
continue chatting or editing after a decision, then advance from the header.
Retry preserves a failed discussion message and its operation.

Summary agent turns use the existing private Git-worktree machinery with only a
review-owned summary candidate. Reviewer provider capabilities remain constrained;
validated structured proposals populate the worktree and human decisions update
the review workflow. Failed/cancelled drafts are marked failed. Other HAD stages
retain their current interaction for subsequent refinement.

Verification: 57 reviewer/native tests passed, including private worktree and
source isolation; 28 author drawer/input-transfer browser checks passed; affected
renderer tests, TypeScript and Biome CI passed. Desktop and 900-pixel rendered
states were inspected. Electron completed a nine-turn fixture-provider workflow,
including hidden initial drawer, physical worktree contents, shared acceptance,
Mini discussion after accepting, rejection, later HAD stages and full restart.
No paid/live inference was used.

Reviewer PDF tabs are replaced by a title-row file dropdown using the existing
Select and the shared author Full-chat file-switcher appearance. It lists project
PDFs, supports main/supporting-file switching and retains the main-paper binding
and workflow. Browser desktop/narrow checks and actual Electron file switching,
Home/reload/crash recovery, storage reset and full restart passed; types and Biome
CI passed. The native comment-selection helper explicitly focuses the PDF before
its synthetic selection, matching ordinary pointer selection after comment UI.

Review sections now expand using shared file-tree rows, indentation, chevrons
and vertical guides. Existing strength/weakness/question points become selectable
children. Summary has Writing and Discussion & refinement views of one document;
the latter unlocks after the first check. Switching flushes edits without another
provider turn, and the selected Summary view persists as a review-scoped UI
preference. Same-document view switching preserves the editor instance/history.
Verification passed affected renderer tests, all six sidebar layout/motion
checks, types and Biome CI. Desktop/narrow views and multi-point folding and
selection were inspected. The full nine-turn Electron workflow passed Summary
folding, view selection/reload, retained pending proposal, no extra inference,
later stages and full restart.

The reviewer stage title now lives in the window title row above the editor,
aligned to the actual editor pane as panels resize. It shares author Full-chat
title typography. Filename/Discussion chrome and the bottom Continue row are
removed; Previous/Next and conditional Skip own stage navigation, with progression
gates preserved. Initial summary checking/retry remains a title-row action.
Verification passed affected renderer tests, TypeScript and Biome CI, plus the
nine-turn actual Electron workflow/restart. Browser checks exercised Previous,
Next and Skip, desktop/narrow layouts and alignment with the editor pane.

### Reviewer storage removal

Settings now reuses Remove stored data for reviewer projects. The confirmation
identifies the role and explicitly includes all reviews, stage/output documents,
deliberation, scores, PDF comments, agent worktrees and cache. Removal targets
only the selected reviewer project ID and keeps the registry identity. Reopening
creates a fresh default review with no selected main paper. Author data, source
files/Git and application settings remain intact; the existing closed-project
maintenance gate prevents concurrent writes or reopening during cleanup.

Verification passed 24 storage unit tests, 11 Settings browser checks including
light/dark confirmation and cancellation, renderer/Electron types and Biome CI.
Both rendered confirmations were inspected. Actual Electron verified removal of
all review data/cache, retained registry/author recovery/source PDF, a new default
review under the same project ID and recovery after full application restart.
Only disposable test profiles were cleared.
