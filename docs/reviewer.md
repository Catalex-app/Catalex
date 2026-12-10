# Reviewing papers

Reviewer mode is for writing a peer review: the paper is on one side, your review on the other, and an assistant can read the paper with you. It builds on the method and principles of [*Sustaining Peer Review in AI-Native Academia* (NeurIPS 2026)](https://openreview.net/forum?id=6gp5uCR2S5). You write the review and make the judgment. The assistant acts as a second reader that checks your draft against the paper, and Catalex records how you used it.

## Start a review

Choose **Reviewer** when you create or open a project from **New Project**. Author and Reviewer keep separate chats, comments and data, even for the same folder, and a folder can be open in only one role at a time. Projects created before Reviewer existed open as Author.

In **Files to Review**, add the PDFs the review covers, such as the paper, its appendix and its supplementary material, and drag them into order. The first file is the main paper. Change the selection later from **Configure files** in the file switch.

## The workspace

The paper is on the left and your review is on the right. **Paper**, **Split** and **Review** choose what is shown. The sidebar shows the review sections and an outline built from the PDF's bookmarks.

As in Author, there are two modes. **Duet** is for writing the review with the assistant. **Artisan** is for working on the project's files yourself, with the same file tools and Git control as Author. The PDFs under review are protected from changes.

Highlight and comment on the paper as you read, with the same colors and comment cards as in [Comments](comments.md).

## Write the review

Duet guides you through **Summary**, **Strong Points**, **Weak Points**, **Questions**, **Feedback**, an optional **Other** section for anything else your review form asks for, and **Assessment**. Write the Summary first; it unlocks the other sections. Each section shows whether it is **Not started**, **In progress** or **Done**.

In **Assessment**, score the paper on scales shown as cards, each with a justification. Use **Edit scales** to rename, reorder, add or remove scales and to change their range and step.

## Work with the assistant

Each section has its own chats, with any agent you have [connected](agents.md#connect-an-agent).

- **Check my draft** checks what you wrote against the paper and explains any issues in chat.
- **Suggest wording** proposes a rewrite that keeps your position and voice. You can also ask for changes in your own words.

Suggested changes appear in the section's editor. Accept or reject each one, or edit it first, as you would review an [agent's draft](agents.md#review-and-apply-changes). The assistant changes only your review sections, never your project files.

Replies cite the paper with numbered references. Click one to open the cited page and underline the passage.

Use **Free Discussion**, the first row of the review list, to ask about the paper outside any section. Select a passage in the paper and choose **Explain passage**, **Background** or **Find in paper**. Here the assistant explains and locates; it does not judge the paper or write review text.

By default, the assistant looks for omissions, misreadings, overstatements and unsupported claims. Change this in **Settings → Agent → Prompts → Reviewer**, which holds Reviewer's own Global Instructions and prompt library.

## Trace and Full Review

**Trace** records how you used the assistant: how much of your current text came from accepted suggestions, each suggestion you accepted or declined next to your own wording, and your chats. Many conferences ask reviewers to disclose AI use; export the Trace as Markdown, or print it, and attach it to that disclosure.

**Full Review** collects your sections on one page, ready to paste into a review form. It shows **Partial** until every section has text and every scale has a score. Export it as Markdown.

## Review rounds

When a paper comes back for another round, start a new round from the **Review** section, optionally keeping your scales. **Review rounds** lets you open, rename, export or delete earlier rounds. Comments and the files under review are shared by all rounds.

Reviews, like comments, stay in Catalex's local app data. To keep them with a project, back up [Catalex's local data](sync-and-recovery.md#backups-and-local-data).
