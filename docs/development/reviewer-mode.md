# Reviewer mode

Issue: Catalex-app/Catalex-tasks#340. Storage foundation: #341; role isolation:
#342; HAD workflow and shared workspace: #343.

## Agreed starting point

Each round in a Reviewer project has an explicitly chosen,
ordered list of PDFs to review, such as the paper, its appendix and its
supplementary material (#432). The first file is the main paper. Other files
are supporting material. Opening a supporting file must not switch the review,
its discussion, or its progress. Author and reviewer modes
must keep their chats and annotations separate even for the same source folder.

Use the Review header’s plus button to start a round with optional file and
scale carry-over. The layers button opens Review rounds to switch, rename,
delete inactive rounds, or export an inactive review.

## Storage foundation

`open_reviewer_project(projectRoot)` creates the first round or opens the current round.
The project registry identifies projects by canonical folder path and role.
Author and reviewer entries for the same folder have independent project UUIDs;
adding the same folder with the same role reopens its existing identity. A missing
role in an older registry or recent entry means Author; unknown roles are errors.
New entries explicitly save their role. Existing author IDs and storage paths
remain unchanged. Roles are fixed: use Home, then add the folder with the other
role to create a separate project. Welcome uses the same role normalization for
its badge, ownership key and opening action.

Reviewer project metadata lives in `projects/<reviewer-project-id>/project.json`,
with `currentReviewId` and ordered `reviewIds` in `reviewer.json`. Each round lives in
`reviews/<review-id>/review.json`. Each review ID identifies one Guided attempt.
Its `workflow.json` stores HAD progress,
point IDs, decisions, discussion history/drafts, document references and events.
Stage wording lives in `summary.md`, `strong-points.md`, `weak-points.md`,
`questions.md` and `feedback.md`. Each file groups original, proposed and final
wording by stable point UUID. `assessment.json` owns configurable dimensions,
human scores, notes and the Assessment status. `review.md` and `trace.md` own the editable generated
outputs (empty until generated). All these files live directly under the same
review-ID folder. Guided exchanges store their sources there with the reply,
including the file, page, exact quote and PDF fingerprint.

Standalone PDF notes, highlights and agent comments use the shared store at
`projects/<reviewer-project-id>/comments/comments.polodb`. Every review in that
Reviewer project sees the same comments. The registered context binds the store
to the Reviewer project and the source path. The Author project has its own
database for the same source path. Reviewer comment writes use no project history
checkpoints. The comment store contains annotations made with the comment tools and UI.

Earlier saved reviews still open. Sources from exchanges before inline references remain in the saved records and trace. Comment databases left under individual review folders stay on disk.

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
creating a new review. Existing review IDs, workflow and runtime files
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
and PDF revision they were made on. Guided assistance reads the current files
in review order, starting with the new main paper.

Writes use the existing atomic file replacement helper. One service-wide lock
serializes reviewer creation and selection across windows. Corrupt, missing,
unsupported, or mismatched saved records produce errors; they are not reset.
This follows the app's existing single native service per profile model, rather
than promising cross-process storage coordination.

## Opening and isolation

New folders opened from the project picker offer Author or Reviewer. Recent
entries retain that role; old entries without a role remain author entries and
keep their existing storage keys. Only one window can open a source folder at
a time. Projects shows **Currently open as Author** or
**Currently open as Reviewer** when the folder is open in the other role.
**Go to window** brings that workspace forward.
Close the open project before opening the folder in the other role.
Trashing source folders and storage maintenance consider both roles.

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
session storage. Draft recovery and proposals use the canonical source path and project role.
Application draft queues use the shared recovery store, with separate records
for Author and Reviewer on the same folder. Reviewer closing flushes its workflow and comments without
saving retained author chat state. Reviewer Freeform uses
`projects/<reviewer-project-id>/sessions/` for chats and checkpoints, shared
across the project’s reviews. Guided discussions remain scoped by review UUID. The reviewer sidebar is resizable and can be hidden from its persistent top-right toggle.

The registered context has fresh domain service state with data rooted under
`projects/<reviewer-project-id>/reviews/<review-id>/runtime-data` and a separate
cache under `projects/<reviewer-project-id>/reviews/<review-id>`.
The shared comment store uses the Reviewer project's `comments` directory. The
host obtains checkpoint and attachment directories from the selected native context
through `project_session_storage`. Application draft recovery stays in the normal
shared application store. Stage drafts use the review-owned files. Comment drafts,
history and panel preferences use the Reviewer project scope. Native broadcasts carry their
storage context so author annotations
cannot be delivered as reviewer annotation updates or vice versa.

Freeform saves user edits and accepted agent proposals to the project folder.
Saves and draft settlements use the shared source lock, as does native history
restore. Reviewer checkpoints live in the Reviewer project’s private history.
Review and deliberation trace exports default to the project folder, while PDF
export requires a destination outside it. Opening a supporting PDF changes
only the viewed document; it does not change the main-paper binding. Missing
papers produce an error with Retry while retaining the saved review identity.

Author cache/history/agent cleanup preserves reviewer records. Reviewer cleanup
does not clear path-keyed author recovery records. Settings identifies project
roles in both the inventory and confirmation. Remove stored data for a reviewer
project deletes its entire private data/cache directories, including every review,
documents, deliberation, scores, comments and agent worktrees. The source folder,
source Git repository, author project data, application settings and registry
identity remain. Reopening starts a fresh round and asks for files.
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
sidebar uses Author’s editable Files section in both Reviewer modes. It marks
the files shown in the reading and writing panes and labels reviewed PDFs with
plain Main or position text. You can create, import, rename, move and trash
project items in the tree. The tree disables rename, move and trash on each
reviewed PDF and its ancestor folders. New files never overwrite existing
files. Reviewer’s shared Comments section manages reviewer annotations and
offers one switch to show or hide them.

Both modes start in Split, with a reading pane on the left and a writing pane on
the right. Home sits by the window controls and each title starts at its pane's
left edge, with the first title after Home. The Paper, Split, and Review switch
sits at the workspace's right edge and remembers the choice per project. When
the sidebar is hidden, the workspace uses the full content width and the
switch stops one gap before the project history controls. Double-click the Split divider to
restore equal pane widths. The split stays even when switching modes.
**Open In** sits next to the sidebar toggle. It opens the project folder in Guided or
when Freeform has no writing file, and opens the active writing file otherwise.
The reading pane remembers its own file and defaults to the main PDF.

### What a restore does in Reviewer

**Rewind** sits before **Open In** in Guided and Freeform and uses the Author
history workspace. Restoring replaces the project files covered by the
checkpoint and restores the Reviewer project's saved PDF annotations from it.
The reading and writing panes reload from disk. Guided's managed workflow,
drafts, and output files stay in app storage and keep their current contents.

A PDF identified as TeX output by its recorder file is excluded from Rewind.
If that PDF has been replaced, annotations restored from an older checkpoint
whose fingerprints differ appear under disconnected comments, with their
records preserved. If restoring removes a reviewed PDF, it stays listed as
missing in the review. The reading pane falls back to the main paper when a
selected supporting PDF disappears, and shows the existing missing-file state
if the main paper is unavailable.

### Guided workspace

Guided opens every file in the reading pane. Text opens as read-only plain text
with line numbers, a minimap, and Find. PDFs and images use their existing
viewers. Guided shows the active review stage above the writing pane. A single
Assessment panel holds the scale cards in saved order with 12 px gaps and scrolls below its
header. In stages with predefined prompts, the shared chat drawer floats over the bottom of the
editor card, within the card's edges. The editor can scroll its last lines above
the drawer. Guided offers Mini and Half using the shared display control.
Assessment and Review use the full stage height. Panels share the workspace
surface and the 8 px pane gap. The Guided sidebar contains review
navigation and files.

Guided stage text and generated outputs share Author's
Markdown editor surface, syntax color settings, line numbers, and minimap.
The minimap fits each card and stays above the chat drawer when one is open.
Suggested wording uses the shared diff colors and change gutter. The editor
header, Review draft row, and text area follow the same order as in Author.
Formatting is disabled while Guided shows a read-only proposal.
Find searches the open stage text or generated document. Use the editor
header button or the usual Find shortcut. Replace is available for editable
text. A pending suggestion supports Find while its wording is read-only.

Both Reviewer modes show an Outline below Files for the PDF in the left pane.
It reuses the Author outline tree, folding, and resizable section presentation, reading PDF
bookmarks through the existing MuPDF worker/cache. Selecting a bookmark moves
to its page and destination; the highlighted heading follows the reading
position. PDFs without bookmarks show an empty state. Broken or external
destinations remain visible without navigation.

The left file switch lists the PDFs under review in review-list order, with
Main and numbered markers. The Files list shows reviewed PDF names, icons,
and markers in Ocean blue, with a matching tint on selection and hover.
Opening any other file switches to Freeform and opens it on the right,
where a second file switch lists those files. Text is
editable and PDFs, images, and binary files use the Author viewers. Each
panel title follows its pane through Paper, Split, and Review. Reviewed PDF
proposals have a whole-file decision on the left. All other proposals appear
on the right. Mini and Half chat remain on the right and hide in Paper view.

Guided and Freeform use separate write panels. Switching modes closes the
outgoing drawer when present and moves the write panels with the shared pane
animation. When its pane settles, the incoming drawer fades in place over
240 ms, then the composer enters. Author uses the same drawer entrance and
waits for its anchor to settle when switching from Artisan to Duet. The sidebar
changes at the mode commit. The reading pane and PDF zoom stay fixed in Split
across the switch. Paper view and reduced motion commit immediately.

Guided and Freeform share the Author PDF selection toolbar, highlight layer,
comment cards, summary, filters and navigation. Choose one of the six colors and
select **Highlight** to mark a passage or **Comment** to open a note. Click a saved
highlight or note to recolor it. The highlight toolbar also lets you remove a
highlight or add a note to it. Highlights count as human comments and appear in
comment navigation under their human comment number. Human notes without a
saved color use the same default yellow as Author comments. Saved agent comments use violet styling. Only human annotations can be recolored.
Comment drafts, history, pending saves and bar preferences are scoped to the
review ID. Saving failures keep the edit available and block Home until saved.
Click a note or highlight to access its range handles. PDF fingerprints keep
the original positions tied to the paper's exact bytes. Use **Manage comments**
to see disconnected notes.

The right workspace panel edits the selected Guided stage using the shared
controlled Markdown editor, formatting toolbar/commands and word counts. Review
and Trace are editable documents once generated. Each text stage opens its one saved text or an empty
editor with a stage-specific hint. The editor uses the stage Markdown file in
review storage, separate from the source manuscript.

Switching modes mounts a fresh drawer for the Guided workflow controller or the
Freeform project sessions. Guided puts the session selector and New chat in
the shared drawer header. Expand and Pop out belong to the stage's main card.
Standalone review pop-outs use the same card stack and editor drawer, with
local Mini and Half preferences.

Review expands to show its outputs in the sidebar. Assessment and each text
stage have a single row. The Review list takes the space left by Files and
Outline, which can still be collapsed or resized.

Set Summary to **Done** to unlock every stage. An assistant reply is optional.
Locked stages show read-only guidance. The title bar and sidebar share status
icons. Review updates its status automatically.

The unlocked stage IDs and selected stage live in workflow.json. Editing
Summary reopens it and leaves earlier unlocks in place. Older workflow files
use their previous current stage to restore access to that stage and every
preceding one, and the saved stage skip flags are removed on load. When an
older Strong Points, Weak Points or Questions stage contains multiple listed
points, loading combines them in order as one Markdown bullet list. Each item
uses the point's final wording when available and its current wording
otherwise. The merged text is human-authored and counts as **Original kept**
if every item was resolved. Otherwise it opens as a draft. Discarded and
skipped entries and recorded events remain in the review history.

A prompted stage with no conversation history starts in Nano. Its floating drawer
shows sessions, predefined prompts and the model picker on one row. The input
and size controls appear after a prompt opens Half. After the first exchange,
the composer accepts free messages. **New chat** in a stage with history keeps
the current Mini or Half mode and opens with the composer ready. Mini uses the
same single-row composer as Author mode. Proposed wording appears in the shared editor diff and Accept
All / Reject All controls. The chat shows a short notice when a reply includes
a revision. **Find gaps** is available even on an empty stage and shows a
numbered list of suggestions in the chat for the reviewer to consider. A failed
turn shows **Failed** under the reply. Click the prompt again or resend the
message to make a new request.

Guided and Freeform share fixed Reviewer instructions for the role and paper
citations. Guided adds the editable Reviewer Global Instructions, current stage
guidance and its tool-free JSON reply rules, in that order. Freeform adds the
shared Author draft, tool and comment instructions and reads the page with
`read_pdf` before citing it. Freeform sends Reviewer Global Instructions as
`[Global]` on the first message. Settings → Agent → Prompts → Reviewer shows
the fixed pieces under **Reviewer (Guided and Freeform)**, **Freeform adds**,
and **Guided adds**. The editable stance is stored as `reviewerAgentPrompt` in
`catalex-settings`, separately from Author's `globalAgentPrompt`.

**Get feedback** submits the editor's wording and returns concerns and
evidence in chat. Check replies discard any replacement wording returned by
the provider. A `changesSuggested` verdict can record a concern without a
proposal.

**Get feedback** and **Suggest wording** reopen finished text with its saved
final wording before sending the request. The reviewer can mark the text done
again after the response or resolve a pending wording proposal.
**Suggest wording** is available in an empty chat and can use saved text. It
sends a point discussion message and preserves any unsent chat draft. The
reviewer can also request wording in a typed message. The default instructions
ask the assistant to keep the reviewer's position and voice in the replacement
and put its commentary in chat. A typed message on a stage with saved,
unfinished wording saves edits and continues the discussion about that text.
A typed message on an empty or finished stage also belongs to the stage.
**Get feedback** and **Suggest wording** attach the stage text automatically. The open stage's text is implicit in the composer and sent
message. Selected passages and other explicit attachments appear as badges.

Selecting text in the review editor adds a live range badge. Pin it to keep the
range while making another selection. In Guided stages with chat, **Send to
chat** on the PDF selection toolbar pins a material excerpt alongside **Add
comment**. Both kinds of excerpt can go with a message or a preset. Composer
attachments reset when switching stages or chats. Sent badges remain with their
message. Click one to open the stage, select the editor range, or open the PDF
at its page.
Editing and autosaving never request assistance. Accepting or rejecting a
suggestion saves the decision and leaves the stage **In progress**. Reopen a
Done stage by choosing **In progress** or typing. Clearing its text returns it
to **Not started** and keeps the cleared text in the history.

Point, discussion, assessment and output edits autosave and flush through the
existing close gate. The first point-ID assignment preserves the mounted editor
and its focus/history. Submitted messages remain in history when a point is edited.

Application preferences use the same settings store and browser session in both
roles, including providers, model defaults, Pi paths and appearance. Reviewer
composer choices stay local to the current review UI; author execution state and
conversations are never restored into the reviewer workflow.

Reviewer chat reuses the shared composer input, model picker, drawer sizing and
display control. Narrow composers fold `/`/`@` shortcuts, Mini moves controls
below long drafts, and the model popup stays anchored and is dismissed with
Escape. Workspace splits keep 280 px panes, and comment bars use the compact
filters. The native Add Comment menu item adds a reviewer note. Freeform shows the shared Agent and Writing
permission controls. Chat Find uses saved session history in Author and Reviewer Freeform;
Guided workflow exchanges do not show it. Standalone PDF range edits
save in the Reviewer project's comment store.

The sequence is Summary, Strong Points, Weak Points, Questions, Feedback,
Assessment and Review. Each text stage has one document. The reviewer can
write multiple strengths, weaknesses or questions as lines or paragraphs within
the stage's document. The viewed stage is saved independently of its completion. Earlier material stays editable, and modifying resolved
material makes generated outputs stale without deleting later work or history.

Each point retains the human original, proposed wording, conversation and
resolution. Accept adopts the proposal, Keep Original preserves the
human text verbatim, and Discuss continues the saved conversation. Find gaps
suggestions stay in their conversation. The Reviewer assistant acts as a
second reader and tests the review for omissions, misreadings, overstatements
and unsupported claims. It leads with its strongest concern and grounds each
factual challenge in an exact sentence from a file under review with its path
and one-based page number. A Guided `noChanges` reply briefly explains what the
assistant checked and leaves the point awaiting the reviewer's **Mark done** decision. Previously
saved `autoApproved` points still count as resolved. Exact copies of earlier
bundled reviewer prompts refresh to these instructions. Custom reviewer and
author prompts are preserved.

Mutations use revision checks and atomic replacement. Stale saves preserve
local edits for retry. Point revisions prevent an agent response from replacing
newer wording. Human point drafts, unsent discussion drafts, notes, assessment
and output edits flush through the normal Home/window-close gate; save errors
keep the workspace open. Provider cancellation participates in native cleanup.

Point at a scale to preview a score and click to select or clear it. Arrow keys
move one step, Home and End jump to the endpoints, and Delete clears the score.
The fill reflects the previewed or committed score from red through amber to green.
An unset score shows a dash beside the highest selectable value. Click the
justification or **Add justification** to edit it in place. Scores and notes
autosave. Clicking outside the note or pressing Escape saves it and ends editing.
Use **Edit scales** in the header to rename scales, change bounds or steps,
and drag handles to reorder. Click the trash icon, then **Delete** to remove
a scale. **Add scale** at the bottom of the list starts a 1–5 scale with step 1.
In the **Editing scales** bar below the header, **Save** applies the draft and
**Cancel** discards it. Escape or leaving Assessment also discards the draft.
Escape dismisses a pending delete confirmation first.
Bounds and step changes clear scores and keep justifications. Renames and moves
keep both. Assessment is **Not started** without a score or justification.
With every score entered, mark Assessment **Done** in the title bar. Changing a
score, note, or scale resets the status.

Review generation requires a completed Summary, resolved points and
a human score for every dimension. Empty optional stages are printed as
“None provided.” Generation includes each resolved stage's text as written and
omits skipped and discarded text. A separate
trace records original/proposed/final positions, discussions, decisions and
archived citation details. New exchanges save the messages and their results.
The trace omits system instructions and paper context from older exchanges.
Both outputs are editable; regeneration requires
explicit replacement of manual edits. Exports use native Save dialogs and
reject destinations inside the source project, including symlink aliases.

## Guidance file

[reviewer-guidance.json](../../apps/desktop/src/reviewer-guidance.json) bundles
the same stage definitions for the Rust service and desktop TypeScript code.
`version` identifies the schema. The `stages` array lists the seven built-in
stage `id` values in workflow order. Each `label` appears in the sidebar and
stage title. Each `reviewHeading` supplies the native review and trace headings
and stage names in agent task text. `kind` distinguishes single-text,
assessment, and output stages. `placeholder` supplies the editor
hint and `optional` identifies stages that may be left empty. `requires` lists
the stages that must be complete for the initial unlock. Opening, editing and
requesting assistance require the target stage to be unlocked.

Guided requests begin with the Reviewer Global Instructions, then append the
current stage's `instructions` when present, followed by the fixed reply format.
The fixed format includes the critique, discussion, suggestion and citation rules.
Each stage's `prompts` list contains the built-in prompts available there.
A prompt's `id` identifies saved preferences, `title` and
`icon` identify it in the UI, `prompt` supplies its text, and `action` routes
its behavior. Prompts shared by several stages use the same ID in each stage.
The saved library skips retired preset IDs on load. The saved **Get feedback**
preference now covers every text stage, including Summary.

## PDF evidence and provider boundary

MuPDF extracts page text and glyph geometry from an immutable PDF snapshot.
The host fingerprints that same snapshot without loading a full PDF in the
renderer. Saved PDF notes and Guided references carry a SHA-1 byte revision,
project-relative file, one-based page and quote. Comment anchors store their
rectangles in page units.
Human selections use the selected glyphs. Inline references use the first matching
passage on the page. Matching folds whitespace and accepts a word broken across
a line with or without its line-end hyphen. The app computes rectangles from
the open PDF when the reviewer clicks a number or chip. A reference opens the
cited page alone when its passage cannot be located or a Guided fingerprint differs.
Changed or missing PDFs preserve saved comment anchors under Manage comments.
An unresolved human comment with empty text is a highlight. The deliberation
trace uses the sources recorded with Guided exchanges.

Sending a message or selecting a predefined prompt sends text from the main paper and
each available supporting PDF under review, in order, along with relevant saved
deliberation to the selected installed Claude, Codex or Pi provider. The files
share a limit of 2,000 pages and 2,000,000 UTF-8 bytes of text. Opening a review,
reading, annotating and writing drafts do not send paper content to a provider.
The UI uses installed-provider readiness/settings;
this integration does not add API-key storage or a separate server.

Review turns use the existing provider transports with a reviewer capability
policy. Claude uses the shared SDK start-turn bridge with user connection
settings and no tools/MCP/plugins/hooks. Codex uses the shared app-server
transport with an ephemeral read-only thread, user connection/model settings,
and disabled execution, apps, plugins, web and inherited MCP capabilities.
Pi uses the shared RPC transport and configured installation/account directory
with an empty tool registry. All Guided turns, including Summary, use a fresh
review-owned temporary directory that is removed after the turn. Guided turns
use separate provider sessions from Author. The service validates structured
responses, verifies every supplied PDF's revision before and after the turn,
and checks each inline reference against its cited file and page. Guided
copies exact passages from the supplied pages. Freeform reads the page with
`read_pdf` before citing. Both put the tag directly after the final punctuation
of a complete sentence. The reply displays its number, and the passage appears
in the reference tooltip. Quote important wording in the sentence itself.
For example, `The evaluation used three datasets.<ref file="paper.pdf" page="4">We evaluated the method on three datasets.</ref>`.
The service removes invalid Guided references and reports the count beneath the
saved reply. Valid references appear as inline numbers in order of first use.
Numbering starts at 1 for each answer and continues across assistant messages
separated by tool calls. Repeated citations of the same file, page and passage
reuse their number. After the last assistant message, the References panel shows
each distinct reference on its own line, in order, as a violet PDF selection
badge. Fold the list to show just the clickable numbers beside the References
heading. Hover or focus an inline or folded number to see its file, page, and
passage. Hover or focus an expanded badge to see the passage. Either action
marks the matching controls within that answer.
No provider result can assign human scores or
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
reply, proposal and evidence references, and any application failure. Find gaps
retains its reply even when the suggestion list is empty. The shared chat
renders these records by stage and keeps request-based message IDs through
streaming completion. The provider receives the review PDFs' text and the
instructions for the turn. The window receives the task for display while the
assistant is responding.
Proposal application uses the existing citation, revision, verdict and
human-decision checks.

## Shared main-to-HAD integration

Reviewer uses the shared PDF preview, editor toolbars, comment cards, workspace
panels, drawer, composer inputs and sidebar outline. Keep shared interaction
fixes in those components. Reviewer supplies Guided composer and source navigation handlers.
Freeform chat uses Reviewer project sessions, so shared history, Find, session
menus and pop-outs operate inside the project's storage context. Guided chat
renders workflow exchanges instead of saved author sessions; saved-session Find,
archive and pop-out actions do not apply to those controlled exchanges.

Standalone PDF selection badges and selection positioning are shared. Clicking
an inline reference number or its badge opens the cited PDF page and temporarily
underlines the passage in violet. The corresponding number and badge stay
marked while the underline is visible. Clicking elsewhere in the PDF, choosing
another reference, or changing files clears the mark.

Application spell-check preferences, personal dictionaries, appearance and native
menus remain shared. Source editing and formatting follow the mounted editor’s
editing state.
Review output documents remain editable through their existing review storage.
The right sidebar keeps the shared outline folding/navigation and resize behavior,
with the drag direction reversed for its right-side placement.

The shared file picker shows main's Recent files and Other files groups in both
roles through `useWorkspaceFileGroups`. Recent history uses the role-scoped
project key, so Author and Reviewer on one folder keep separate histories.
Freeform sidebar sections follow Author's collapse rule: every section has its
arrow, the first open section fills the stack, and the last open section stays
open.

Freeform uses the same Claude, Codex and Pi permissions, MCP tools and draft
sandbox as Author. Each provider conversation receives the ordered reviewed
paths and an instruction to leave them alone, then a notice when the list or
file fingerprints change. Auto-apply holds any draft that touches a reviewed
path for manual approval. Settings →
Agent → App instructions has an Author/Reviewer picker that also selects the
editable Global Instructions. Reviewer shows the Freeform role text and the fixed
Guided reply format. Reviewer Global Instructions default to the second-reader
stance. Guided uses the current text on every request. Claude, Codex and Pi Freeform
receive the selected role’s Global Instructions after the role session text on the
first turn of a new provider session. Resumed provider sessions keep their history.

### Catalex 0.4.0

Guided and Freeform use the shared Modern and Classic workspace surfaces,
sidebar rows, outline fold controls, menus and dialogs. The stacked Guided
cards, stage-specific chat, right sidebar and Files to Review flow keep their
Reviewer layouts. New Project and Configure Project use the shared dialog
surface and retain their fields and actions.

Guided **Send to chat** adds a selection to the Guided composer. Review notes
can be sent as badges. Freeform uses the shared chat actions. Guided and
Freeform share inline reference numbers, the References row and temporary PDF
underlines.
The action for attaching a note to a review point was removed. Older point and
discussion evidence IDs are ignored on load.

Author and Reviewer Freeform share the Agent and Writing permission controls.
Guided offers Claude, Codex and Pi with its strict one-shot policy. Reviewer
provider choices exclude Antigravity, including when it is the application default.
