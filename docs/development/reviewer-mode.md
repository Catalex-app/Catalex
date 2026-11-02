# Reviewer mode

Issue: Catalex-app/Catalex-tasks#340. Storage foundation: #341.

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
The existing canonical source-project registry is reused to locate app-managed
storage. A separate reviewer project UUID and default review UUID are stored in
`projects/<source-project-id>/reviewer/project.json`. The review lives in
`reviewer/reviews/<review-id>/review.json`; future transcripts, annotations,
workflow state, and outputs belong under that review ID. Author sessions,
comments, and manuscripts are not modified by the reviewer module.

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

Reviewer projects open in a dedicated window with a persistent Electron browser
partition keyed by the review UUID. This isolates the existing browser-backed
chat recovery, draft queues, reader preferences, and layout settings without
rewriting every path-keyed store or migrating author profiles. Reader settings
start with their normal defaults and remain local to that review.

One native service process continues to serve the whole app. Electron registers
each reviewer window through the internal `__register_reviewer_context` command
before loading its renderer. Renderer IPC rejects internal `__` commands, and
the host derives window identity from the sender. Ordinary command arguments
cannot select or change storage contexts. Registration cannot rebind an existing
reviewer window. Closing/reloading cancels the correct context's operations;
closing the window releases registration after cleanup.

The registered context has fresh domain service state with data rooted under
`reviewer/reviews/<review-id>/runtime-data` and a separate app-managed cache.
Existing session/comment/draft implementations run against these roots. The
host obtains checkpoint/attachment directories from the selected native context
through `project_session_storage`, rather than reconstructing author paths.
Workspace recovery files and cross-window notifications are scoped to the same
review. Native broadcasts carry their storage context so author annotations
cannot be delivered as reviewer annotation updates or vice versa.

Reviewer source filesystem mutations, source Git/history restoration, and
author agent execution are unavailable in this initial opening screen. PDF
export must target outside the source folder. Opening a supporting PDF changes
only the viewed document; it does not change the main-paper binding. Missing
papers produce an error with Retry while retaining the saved review identity.

Author cache/history/agent cleanup preserves reviewer records. Full project
data cleanup refuses a project containing reviewer data rather than deleting
it silently. A dedicated reviewer-deletion flow remains future work.

## Remaining integration

The opening screen reuses the existing PDF preview. The mirrored PDF/chat/right
sidebar layout, annotation UI, guided HAD step/sub-point orchestration, evidence
tools, constrained agents, and editable review plus deliberation trace outputs
remain subsequent slices. The independent chat/comment storage is ready but
those reviewer controls are not yet exposed. Reuse agent sandbox infrastructure
with a protected source folder and review-owned writable workspace.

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
denied internal/source-write operations, and restarts the full application.
Screenshots are saved under `output/playwright/electron/reviewer-opening/`.
