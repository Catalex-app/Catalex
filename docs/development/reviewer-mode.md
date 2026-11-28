# Reviewer mode

Issue: Catalex-app/Catalex-tasks#340. Storage foundation: #341; role isolation:
#342; HAD workflow and shared workspace: #343.

## Agreed starting point

A folder opened as a reviewer project has one review and an explicitly chosen,
ordered list of PDFs to review, such as the paper, its appendix and its
supplementary material (#432). The first file is the main paper. Other files
are supporting material. Opening a supporting file must not switch the review,
its discussion, or its progress. Author and reviewer modes
must keep their chats and annotations separate even for the same source folder.

The review has a UUID independent of both the project and PDF path. Future
multiple-review support can add a selector and additional review records without
changing existing review identities. Automatic one-review-per-PDF behavior is
not part of the initial design.

## Storage foundation

`open_reviewer_project(projectRoot)` creates or reopens the default review.
The project registry identifies projects by canonical folder path and role.
Author and reviewer entries for the same folder have independent project UUIDs;
adding the same folder with the same role reopens its existing identity. A missing
role in an older registry or recent entry means Author; unknown roles are errors.
New entries explicitly save their role. Existing author IDs and storage paths
remain unchanged. Roles are fixed: use Home, then add the folder with the other
role to create a separate project. Welcome uses the same role normalization for
its badge, ownership key and opening action.

Reviewer project metadata lives in `projects/<reviewer-project-id>/project.json`,
with its default-review pointer in `reviewer.json`. The review lives in
`reviews/<review-id>/review.json`; `workflow.json` stores HAD progress,
point IDs, decisions, discussion history/drafts, document references and events.
Stage wording lives in `summary.md`, `strong-points.md`, `weak-points.md`,
`questions.md` and `feedback.md`. Each file groups original, proposed and final
wording by stable point UUID. `assessment.json` owns configurable dimensions,
human scores and rationales. `review.md` and `trace.md` own the editable generated
outputs (empty until generated). All these files live directly under the same
review-ID folder, independently of the source project and other reviews;
`comments/comments.polodb` stores PDF-native comments and citation anchors using
the existing comment database transaction and docs/rooms/messages layout.
Existing `evidence.json` records are validated and imported once, retaining the
original file as a backup. Comment IDs and HAD evidence links stay unchanged.
Author sessions,
comments, and manuscripts are not modified by the reviewer module.

Workflow disk format 2 references exact UTF-8 byte ranges in the Markdown
documents and verifies document checksums. Historical submitted wording remains
in discussion records; editable point/output text has a single document owner.
The existing renderer/provider API receives the hydrated workflow model, so
changing storage does not create a second editor save path. Files are internally
managed: unsupported external edits or missing documents produce an error while
preserving the saved files, rather than guessing how to remap text ranges.

Multi-file saves first publish a recoverable `.workflow-write.json` transaction,
then replace documents and finally `workflow.json`. The next read finishes an
interrupted transaction before returning content; identity/revision conflicts
stop recovery without overwriting another review. New reviews use the document
layout directly; this development change adds no migration or backup mechanism
for earlier workflow formats. The registry and author storage do not change.

Reviews saved by the earlier nested layout are promoted on first reviewer open.
The registry retains the original reviewer UUID and a temporary source-ID pointer
until directory/manifest/cache moves finish. Interrupted moves resume without
creating a new review. Existing review IDs, workflow, comments and runtime files
move together; author data stays in place. This is an on-demand compatibility
path, not a startup rewrite of all projects.

`set_review_files(projectRoot, reviewId, expectedRevision, files)` replaces the
ordered files under review with existing project-relative PDFs: at least one,
at most 100, none twice. `review.json` saves them as `files`, and `mainPdf` is
always the first. A record saved before several files could be chosen has only
`mainPdf` and is read as that one file; it is rewritten when the list changes.
The service checks project ownership and the saved revision before updating. A
stale save fails rather than overwriting a newer selection. Repeating the
current list is idempotent. Reopening retains the saved paths even if a file is
missing. A missing file already in the list can be kept, moved or removed, but
not added back once removed.

Reordering can change the main paper. The workflow's `mainPdf` follows the
review on its next load without counting as an edit; written points,
discussions and decisions are kept. Comments and citations keep the file, page
and PDF revision they were made on. Guided assistance reads the main paper
only, so later turns use the new first file.

Writes use the existing atomic file replacement helper. One service-wide lock
serializes reviewer creation and selection across windows. Corrupt, missing,
unsupported, or mismatched saved records produce errors; they are not reset.
This follows the app's existing single native service per profile model, rather
than promising cross-process storage coordination.

## Opening and isolation

New folders opened from the project picker offer Author or Reviewer. Recent
entries retain that role; old entries without a role remain author entries and
keep their existing storage keys. Ownership is exclusive per canonical folder
and role, so one author and one reviewer window may use the same source folder.
Trashing source folders and storage maintenance still consider both roles.

Both roles open through `documentStore.openProject(path, role)` in the existing
renderer and native window. React replaces Welcome with the selected workspace;
there is no secondary view, retained Welcome document, browser partition switch,
or window animation. Home uses the shared project-close path: it saves pending
writes, releases ownership and the reviewer context, resets the role, and renders
Welcome. Failed opening releases the newly acquired context. Renderer reload
queries the host's active project role and restores reviewer state before mounting
the workspace. Ordinary application settings, theme and appearance use the same
browser session in both modes.

One native service process serves the app. Electron registers each reviewer
through the internal `__register_reviewer_context` command before loading project
files. The host derives the active service context from the requesting window;
renderer arguments cannot choose it or issue internal commands. Each request
captures its context before awaiting work. Reload/crash cancels active operations;
Home and native window close release registration after cleanup. Registration
binds the source root, preventing redirected evidence or provider reads.

Reviewer opening restores Freeform chats from the Reviewer project’s own
session storage. It skips author history restoration and author file-watch
effects. Application draft queues keep the same storage/revision scope across
roles; their normal application hydration runs once on renderer startup. Reviewer closing flushes its workflow and evidence without
saving retained author chat state. Reviewer Freeform uses
`projects/<reviewer-project-id>/sessions/` for chats and checkpoints, shared
across the project’s reviews. Guided discussions remain scoped by review UUID. The reviewer sidebar is resizable and can be hidden from its persistent top-right toggle.

The registered context has fresh domain service state with data rooted under
`projects/<reviewer-project-id>/reviews/<review-id>/runtime-data` and a separate
cache under `projects/<reviewer-project-id>/reviews/<review-id>`.
Existing session/comment/draft implementations run against these roots. The
host obtains checkpoint/attachment directories from the selected native context
through `project_session_storage`, rather than reconstructing author paths.
Application draft recovery stays in the normal shared application store; review
drafts and evidence use the review-owned files. Native broadcasts carry their
storage context so author annotations
cannot be delivered as reviewer annotation updates or vice versa.

Reviewer source filesystem mutations and source Git/history restoration are
unavailable. Freeform uses the shared chat UI with read-only provider access. PDF and review/trace
export must target outside the source folder. Opening a supporting PDF changes
only the viewed document; it does not change the main-paper binding. Missing
papers produce an error with Retry while retaining the saved review identity.

Author cache/history/agent cleanup preserves reviewer records. Reviewer cleanup
does not clear path-keyed author recovery records. Settings identifies project
roles in both the inventory and confirmation. Remove stored data for a reviewer
project deletes its entire private data/cache directories, including every review,
documents, deliberation, scores, comments and agent worktrees. The source folder,
source Git repository, author project data, application settings and registry
identity remain. Reopening creates a new default review and asks for its files.
Storage maintenance requires the project closed in every window and prevents
opening it during cleanup. Author storage containing old nested reviewer records
is still protected from full author cleanup.

## Workspace and deliberation

A review without files opens the **Files to Review** popup. It lists only the
files under review, in order. The first is the main paper: its row carries a
Main tag and a line separates it from the rows below. **Add file** searches the
project's remaining PDFs by name or folder and appends the chosen one, so
adding never moves another file; a project with a single PDF starts with it as
the main paper. Each row has a grip to drag it (the arrow keys move it one
place) and a remove button. Moving a file to the top makes it the main paper.
Rows show the file name before its folder. Closing the popup without saving leaves a
**Choose files** card in its place. In Guided, the title-bar file list shows only the files under review: the
main file, a divider, then the other files in their order. A supporting file
opened from the sidebar is listed after another divider while it is viewed. The
list has a width limit, and a **Configure files** row stays in view at its
bottom while the files scroll; it reopens the popup and is unavailable while
assistance is running. Saving shows the main
paper after the first choice, or when the viewed file left the review. The
sidebar Files section still lists every project file and badges the files under
review with Main or their position. Freeform keeps the full file list.

Guided shows the selected file on the left and a stack of review cards on the
right. The title bar above the stack shows the active review stage and its
navigation controls. Each stage supplies its own cards: text stages and the
generated outputs use one editor card, an assessment dimension uses a rating
card above its rationale editor card, and Set scales and choosing files
use one card each. The last stage card fills the remaining height. The review
chat is always the bottom card, in its Nano, Mini or Half size, and its session
controls live in that card. Cards share the workspace panel surface and the
8 px pane gap; the chat card reuses the shared drawer with its docked layout,
so it resizes the cards above instead of covering them. Its drag handle sits in
the gap above the chat card, which is 16 px to give the handle room; Guided has no Mini/Half switch. Clicking the
handle toggles the two sizes and dragging it opens or resizes the chat. While a
drag from Half is close enough to collapse, the handle becomes a Mini indicator
so releasing there is predictable. The session selector and New chat stay in
the chat's tab row. As a card, the docked chat insets its rows by
the 8 px used by workspace panel headers. Its input has no box of its own: like a
comment card in edit mode, the input area runs edge to edge across the bottom
of the card and is told apart by its faint fill alone, with no divider. The
card's outline is drawn under the content and stops where that fill begins, so
the fill itself is the card's edge there, as it already appears in dark mode. The
prompt box keeps the drawer's styling. The floating Freeform and Author drawers keep their outlined input. The Guided sidebar
contains review navigation and files. Editor and Preview remain available for files with
both views.

Both Reviewer modes show an Outline below Files for the open PDF. It reuses the
Author outline tree, folding, and resizable section presentation, reading PDF
bookmarks through the existing MuPDF worker/cache. Selecting a bookmark moves
to its page and destination; the highlighted heading follows the reading
position. Supporting PDFs have their own outlines without changing the main
paper or review progress. PDFs without bookmarks show an empty state; broken
or external destinations remain visible without navigation.

Freeform uses Author’s Editor, Split, and Preview layouts for the selected file.
Split puts preview on the left and read-only source on the right. Mini and Half
use the same title-bar file tabs for PDFs and split files. Full puts chat on the
right and uses the title bar to select a file on the left. Files stays in the
sidebar and Sessions opens above it in Full. Sidebar sections use the shared
height transition on mode changes. Switching modes preserves the selected file
and drawer size. If Freeform was in Full, Guided uses the last drawer size and
returning to Freeform restores Full. Selecting a file never changes the
main-paper binding.

Reviewer comments use the author PDF comment cards, selection action, editing,
save/cancel/delete/resolve controls, summary and navigation bar. Their ocean-blue
tone (#277DA1) has white text; author yellow/purple styling is unchanged. Comment
draft/history/save keys and bar preferences use a review-ID scope, separate from
the source-project path. Saving failures retain the editable text and block Home
until saved. Deleted comments disappear from cards and the bar but retain their
archived anchors for HAD citations. PDF fingerprints prevent highlights from
reattaching silently after the paper changes.

The right workspace panel edits the selected HAD section/point using the shared
controlled Markdown editor, formatting toolbar/commands and word counts. Review
and Trace are editable documents once generated; assessment retains its human
score/rationale form. The editor selects a point's text within its stage Markdown
file; it does not edit source manuscript buffers or expose the internal file
structure. Point/review identity and revisions select their durable content.

Switching modes mounts a fresh chat for the Guided workflow controller (the
docked card) or the Freeform project sessions (the floating drawer). Guided
keeps its stage controls in the title bar. Expand and Pop out belong to the
stage's main card. Standalone review pop-outs show the same card stack and
retain their local Nano, Mini and Half chat sizes.
Previous/Next navigate reached stages; Next
advances the current stage only when its HAD requirements are met. Skip appears
for the current empty optional stage. The initial Check summary and retry actions
remain available in that title row. Multi-point creation stays with stage tools.

Review navigation reuses the file tree's shared rows, chevrons, indentation and
vertical guide. Entering a stage expands it; its chevron folds/unfolds the child
list independently of navigation. Strengths, weaknesses and questions expose their
existing workflow points, including resolution and current-point selection.
Summary adds Writing and Discussion & refinement views of the same saved text.
Writing hides the discussion drawer and proposal diff; discussion restores them.
Discussion becomes available after the first explicit check. Selecting either
view flushes edits but never requests inference or discards deliberation. The
chosen Summary view is saved with review-owned workflow state; switching views
of the same Summary preserves the mounted editor and its history.

Summary has one authoritative saved progression: Writing, Discussion, Completed.
Submitting the first explicit check enters Discussion. Accepting or rejecting
agent wording records a text decision while leaving that phase open. The header's
Next stage action completes Summary and opens Strong Points. The sidebar count
and substep checkmarks read this phase directly (0/2, 1/2, 2/2); they no longer
count the single document's wording decision. Browsing Writing or Discussion
changes the saved view without changing progress or invoking a provider. Editing
a completed summary reopens Discussion and blocks final generation until Summary
is explicitly completed again, while preserving work in later sections. Both
phase and view live in workflow.json; there is no separate browser progress or
Summary-view preference. Pre-change development workflows require a fresh review;
this change adds no migration or automatic deletion.

Summary begins with the editor card above a Nano chat card, which offers only
Check summary and the model picker. Checking submits the draft, starts the
reviewer agent with the internal summary prompt and opens the chat card in Half
size. Mini uses the same single-row composer as author mode. Proposed
wording appears in the shared editor diff and Accept All / Reject All controls;
the saved summary is updated only by a human decision. After either decision,
the reviewer can edit and continue the conversation, or advance to Strong Points
from the header. A failed turn can be retried without repeating the message.

Reviewer behavioral instructions follow the author's saving format: a bundled
TypeScript default (`default-reviewer-agent-prompt.ts`) and a separate string
`reviewerAgentPrompt` in the existing `catalex-settings` store. Author
`globalAgentPrompt`, its default text, Settings editor and first-session
application are unchanged. Reviewer requests read the latest reviewer value on
every call, including retries; Codex, Claude and Pi receive it through their
reviewer adapters. Native code adds the fixed JSON response protocol and keeps
response validation in place. The reviewer prompt has independent set/reset
operations for future editing, but no new Settings editor is exposed yet.

For Summary turns, the reviewer harness uses the author agent's Git worktree
storage to create a review-owned, single-document sandbox. Provider tools remain
disabled; a validated structured proposal is written to the candidate document
and the HAD decision controls acceptance. The paper and author workspace are not
part of that worktree. Other review stages retain their existing workflow.

For other stages, Get feedback explicitly submits the editor's wording. Send
in the drawer submits a discussion message about the selected, submitted point;
editing/autosaving documents does not request assistance. Summary discussion
submits new wording automatically when the reviewer sends a message. Elsewhere,
new wording must be submitted before continuing discussion. Suggestions remain
pending until accepted. Other stages show resolved wording read-only until Edit
point reopens it. Editing a pending human point does not silently adopt an
unaccepted AI proposal.

Point, discussion, assessment and output edits autosave and flush through the
existing close gate. The first point-ID assignment preserves the mounted editor
and its focus/history. Submitted messages remain in history when a point is
edited, and retrying a submission does not duplicate the human message.

Application preferences use the same settings store and browser session in both
roles, including providers, model defaults, Pi paths and appearance. Reviewer
composer choices stay local to the current review UI; author execution state and
conversations are never restored into the reviewer workflow.

Reviewer chat reuses the shared composer input, model picker, drawer sizing and
display control. Narrow composers fold `/`/`@` shortcuts, Mini moves controls
below long drafts, and the model popup stays anchored and is dismissed with
Escape. Workspace splits keep 280 px panes, and comment bars use the compact
filters. The native Add Comment menu item adds a reviewer note. Writing
permission controls stay hidden. Chat Find uses saved session history in Author and Reviewer Freeform;
Guided workflow exchanges do not show it. Resizing a standalone PDF highlight
edits author project comments, so reviewer notes cannot be resized yet.

The sequence is Summary, Strong Points, Weak Points, Questions, Feedback,
Assessment and Review. Summary/Feedback each have one point; strengths,
weaknesses and questions have independent points. Current progress is separate
from the viewed step. Earlier material stays editable, and modifying resolved
material makes generated outputs stale without deleting later work or history.

Each point retains the human original, proposed wording, conversation, citation
IDs and resolution. Accept adopts the proposal; Keep Original preserves the
human text verbatim; Discuss continues the saved conversation. AI suggestions
remain pending until accepted or discarded. A structured `noChanges` verdict
with no proposed edit, additional points or citations can auto-approve a human
point. Its response uses brief natural-language agreement rather than a required
shorthand or fixed phrase. The prompt permits genuine agreement and discourages
invented objections and unnecessary stylistic rewrites; substantive concerns
must use a different verdict. Unmodified copies of the previous bundled reviewer
prompt refresh to these instructions; custom reviewer and author prompts are preserved.
Semantic splitting previews candidate points for human confirmation.

Mutations use revision checks and atomic replacement. Stale saves preserve
local edits for retry. Point revisions prevent an agent response from replacing
newer wording. Human point drafts, unsent discussion drafts, notes, assessment
and output edits flush through the normal Home/window-close gate; save errors
keep the workspace open. Provider cancellation participates in native cleanup.

Assessment dimensions are configurable; only human actions set scores and
rationales. Review generation deterministically assembles resolved material,
preserving kept originals and omitting skipped/discarded points. A separate
trace records original/proposed/final positions, discussions, decisions and
archived citation details. Both outputs are editable; regeneration requires
explicit replacement of manual edits. Exports use native Save dialogs and
reject destinations inside the source project, including symlink aliases.

## Guidance file

[reviewer-guidance.json](../../apps/desktop/src/reviewer-guidance.json) bundles
the same stage definitions for the Rust service and desktop TypeScript code.
`version` identifies the schema. The `stages` array lists the seven built-in
stage `id` values in workflow order. Each `label` appears in the sidebar and
stage title. Each `reviewHeading` supplies the native review and trace headings
and stage names in agent task text. `kind` distinguishes single-point,
multi-point, assessment, and output stages. `placeholder` supplies the editor
hint and `optional` records which stages can be skipped. `requires` lists
prerequisites for the current linear order. The workflow does not enforce
`requires` yet.

Guided requests append the current stage's `instructions`, when present, before
the response protocol. Each stage's `prompts` list contains the built-in prompts
available there. A prompt's `id` identifies saved preferences, `title` and
`icon` identify it in the UI, `prompt` supplies its text, and `action` routes
its behavior. Prompts shared by several stages use the same ID in each stage.

## PDF evidence and provider boundary

MuPDF extracts page text and glyph geometry from an immutable PDF snapshot.
The host fingerprints that same snapshot without loading a full PDF in the
renderer. Notes and citations carry a SHA-1 byte revision, project-relative file,
one-based page, quote and normalized rectangles. Human selection uses actual
glyphs; repeated AI quotes stay unlocated until disambiguated. Changed/missing
PDFs preserve historical anchors and surface their status instead of silently
moving highlights. The existing selection toolbar, highlight layer and comment
cards display these PDF anchors without requiring SyncTeX or LaTeX files.

An explicit Send/Retry/Find gaps/Split action sends extracted main-paper text
and relevant saved deliberation to the selected installed Claude, Codex or Pi
provider. Opening a review, reading, annotating and writing drafts do not send
paper content to a provider. The UI uses installed-provider readiness/settings;
this integration does not add API-key storage or a separate server.

Review turns use the existing provider transports with a reviewer capability
policy. Claude uses the shared SDK start-turn bridge with user connection
settings and no tools/MCP/plugins/hooks. Codex uses the shared app-server
transport with an ephemeral read-only thread, user connection/model settings,
and disabled execution, apps, plugins, web and inherited MCP capabilities.
Pi uses the shared RPC transport and configured installation/account directory
with an empty tool registry. Turns run in review-owned temporary directories;
author provider sessions are never resumed. Structured responses are validated,
quotes checked against supplied pages, and the bound source PDF hash checked
before and after each turn. No provider result can assign human scores or
resolve a point as accepted. Cancellation/timeout stops the provider process
tree; partial or invalid responses do not become decisions.

## Verification

Native process tests in `backend/tests/reviewer_persistence.rs` exercise stable
review identity and host-registered context isolation across process restarts.
Ownership, recent-project persistence, and managed-storage category boundaries
also have focused module tests.

For the actual renderer/preload/Electron/native flow, build the development
Electron main/preload, bridge, and native service; start Vite at port 5173; then
run `node apps/desktop/e2e/electron/reviewer-opening-smoke.mjs`. Override
`CATALEX_DEV_URL` if necessary. The check uses a disposable profile and sample
PDFs, exercises both window roles, verifies chat/annotation/event isolation and
denied internal/source-write operations, native-window/Home alignment, PDF
notes, renderer reload, and full application restart.
Screenshots are saved under `output/playwright/electron/reviewer-opening/`.

`reviewer-preferences-smoke.mjs` checks initial and live application agent
preferences across same-renderer role changes while preserving project state.

`reviewer-workflow-smoke.mjs` uses a local provider executable fixture and a
disposable profile to exercise real provider IPC, decisions, citations, exports
and persistence without a paid/live request. It seeds preferences only in the
normal app session and checks discovered-model resolution. The development-only
`?debug=reviewer-workspace` browser harness exercises the actual UI with
deterministic workflow/provider fixtures, including cancellation and failures.

Reviewer exchanges are retained as `agentExchange` workflow events. Each event
captures the human task included in the provider request, the complete readable
reply, exact reviewer instructions/protocol and paper/history context, proposal
references and any application failure. Find gaps and Split retain their replies
even when no points are returned. The shared chat renders these records by stage,
keeps request-based message IDs through streaming completion, and exposes the
request snapshot under Sent context. Proposal application still uses the existing
citation, revision, verdict and human-decision checks.

## Shared main-to-HAD integration

Reviewer uses the shared PDF preview, editor toolbars, comment cards, workspace
panels, drawer, composer inputs and sidebar outline. Keep shared interaction
fixes in those components; Reviewer supplies its workflow and evidence adapters.
Freeform chat uses review-owned saved sessions, so shared history, Find, session
menus and pop-outs operate inside that review's storage context. Guided chat
renders workflow exchanges instead of saved author sessions; saved-session Find,
archive and pop-out actions do not apply to those controlled exchanges.

Standalone PDF selection badges and selection positioning are shared. Reviewer
evidence retains its quoted passage, page and PDF revision as a citation record.
The evidence API supports note editing, resolution, deletion and locating an
existing quote, but not replacing its quoted range. Consequently the shared PDF
highlight resize handles remain disabled for the Reviewer evidence adapter;
resizing Author standalone-PDF comments still uses the shared implementation.
Do not route evidence edits through the Author comment store to enable handles.

Application spell-check preferences, personal dictionaries, appearance and native
menus remain shared. Source editing and formatting follow the mounted editor's
read-only state; Reviewer source files retain their host-enforced write boundary.
Review output documents remain editable through their existing review storage.
The right sidebar keeps the shared outline folding/navigation and resize behavior,
with the drag direction reversed for its right-side placement.

The shared file picker shows main's Recent files and Other files groups in both
roles through `useWorkspaceFileGroups`. Recent history uses the role-scoped
project key, so Author and Reviewer on one folder keep separate histories.
Freeform sidebar sections follow Author's collapse rule: every section has its
arrow, the first open section fills the stack, and the last open section stays
open.

Reviewer chats are offered only the tools whose `ToolDef` sets `reviewer`
(`read_pdf`, `ask_user`, `list_comments`). The MCP catalog, dispatch guard and
the Claude and Codex permission lists all derive from that flag. Settings →
Agent → App instructions has an Author/Reviewer picker; Reviewer shows the
session text Freeform chats receive and the response format Guided requests
append after the Reviewer instructions.
