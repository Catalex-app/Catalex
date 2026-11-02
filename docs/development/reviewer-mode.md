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

## Remaining integration

The foundation does not yet expose reviewer mode in project opening or connect
review records to chat, annotations, or agents. Next steps are mode-aware recent
projects and window ownership; PDF/main-paper selection; the mirrored reviewer
layout using existing visual primitives; durable HAD step/sub-point state;
evidence tools and constrained agents; and editable review plus deliberation
trace outputs. Reuse agent sandbox infrastructure with a protected source
folder and review-owned writable workspace.
