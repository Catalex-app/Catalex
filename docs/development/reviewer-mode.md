# Reviewer mode

Issue: Catalex-app/Catalex-tasks#340. Storage foundation: #341; role isolation:
#342; HAD workflow and shared workspace: #343.

## Agreed starting point

A folder opened as a reviewer project has one review and one explicitly selected
main PDF. Other files are supporting material. Opening a supporting file must not
switch the review, its discussion, or its progress. Author and reviewer modes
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
`reviews/<review-id>/review.json`; `workflow.json` stores the HAD state,
decisions, discussion drafts, assessment, editable outputs and trace events;
`comments/comments.polodb` stores PDF-native comments and citation anchors using
the existing comment database transaction and docs/rooms/messages layout.
Existing `evidence.json` records are validated and imported once, retaining the
original file as a backup. Comment IDs and HAD evidence links stay unchanged.
Author sessions,
comments, and manuscripts are not modified by the reviewer module.

Reviews saved by the earlier nested layout are promoted on first reviewer open.
The registry retains the original reviewer UUID and a temporary source-ID pointer
until directory/manifest/cache moves finish. Interrupted moves resume without
creating a new review. Existing review IDs, workflow, comments and runtime files
move together; author data stays in place. This is an on-demand compatibility
path, not a startup rewrite of all projects.

`select_review_main_pdf(projectRoot, reviewId, expectedRevision, mainPdf)` binds
an existing project-relative PDF. The service checks project ownership and the
saved revision before updating. A stale save fails rather than overwriting a
newer selection. Repeating the current selection is idempotent. Binding a
different PDF is deliberately unsupported until replacement/version rules are
defined. Reopening retains the selected path even if the file is missing.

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

Reviewer opening skips author chat/history restoration and author file-watch
effects. Application draft queues keep the same storage/revision scope across
roles; their normal application hydration runs once on renderer startup. Reviewer closing flushes its workflow and evidence without
saving retained author chat state. Author data continues to use its existing
paths. Review data and provider sessions remain scoped by review UUID. The reviewer sidebar stays visible and resizable.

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

Reviewer source filesystem mutations, source Git/history restoration, and
author agent execution are unavailable. PDF and review/trace
export must target outside the source folder. Opening a supporting PDF changes
only the viewed document; it does not change the main-paper binding. Missing
papers produce an error with Retry while retaining the saved review identity.

Author cache/history/agent cleanup preserves reviewer records. Reviewer cleanup
does not clear path-keyed author recovery records. Full project data cleanup
refuses a project containing reviewer data rather than deleting
it silently. A dedicated reviewer-deletion flow remains future work.

## Workspace and deliberation

The workspace reuses the author Home control, traffic-light header, file tabs,
workspace panels, PDF viewer and resizable sidebar. The PDF is on the left,
guided discussion beside it, and review navigation and files in
the far-right sidebar. Supporting PDFs open in tabs without changing the review.
The sidebar shares the author section frames, height allocation, resize behavior
and utility controls. Review stays expanded and takes the remaining height;
Files collapses toward the bottom and scrolls independently.

Reviewer comments use the author PDF comment cards, selection action, editing,
save/cancel/delete/resolve controls, summary and navigation bar. Their ocean-blue
tone (#277DA1) has white text; author yellow/purple styling is unchanged. Comment
draft/history/save keys and bar preferences use a review-ID scope, separate from
the source-project path. Saving failures retain the editable text and block Home
until saved. Deleted comments disappear from cards and the bar but retain their
archived anchors for HAD citations. PDF fingerprints prevent highlights from
reattaching silently after the paper changes.

The discussion uses the author chat workspace, message bubbles, composer input
and model picker. A controlled adapter supplies HAD messages and actions without
opening author chat sessions. Each step starts with a local assistant instruction;
Send records the human submission and requests assistance. Relevant responses
offer Accept revision, Keep original, Discuss and Edit point. Unsent text stays
in the composer; submitted messages remain in history when a point is edited.
Retrying the same submission does not add a duplicate human message.

Application preferences use the same settings store and browser session in both
roles, including providers, model defaults, Pi paths and appearance. Reviewer
composer choices stay local to the current review UI; author execution state and
conversations are never restored into the reviewer workflow.

The sequence is Summary, Strong Points, Weak Points, Questions, Feedback,
Assessment and Review. Summary/Feedback each have one point; strengths,
weaknesses and questions have independent points. Current progress is separate
from the viewed step. Earlier material stays editable, and modifying resolved
material makes generated outputs stale without deleting later work or history.

Each point retains the human original, proposed wording, conversation, citation
IDs and resolution. Accept adopts the proposal; Keep Original preserves the
human text verbatim; Discuss continues the saved conversation. AI suggestions
remain pending until accepted or discarded. Only a strict structured LGTM
response with no caveat or proposed change can auto-approve a human point.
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
