# Changelog

## [0.5.0]

### TL;DR

On the flip side of writing a paper is… reviewing!

Catalex now has a Reviewer mode! It builds on the method and principles of [this paper](https://openreview.net/forum?id=6gp5uCR2S5), a great work by my labmate Sihang Zhao.

- New **Reviewer** role: open the paper you are reviewing next to your own review, write it section by section, and score it on scales you define.
- In Reviewer's **Duet** mode, an assistant reads the paper with you. It checks your draft against the paper, suggests wording you can accept or reject change by change, and links each claim to the passage it cites.
- **Trace** records how much of your review came from the assistant's suggestions. Export it as Markdown or print it. **Full Review** collects your sections for pasting into a review form.
- One **New Project** popup for every source, including cloning from any Git host, and a **Projects** list that keeps every project with its role.
- Rename a project or point it at a moved folder from **Configure project**. History, chats, comments and reviews stay with it.
- Agents can now view PDF pages as images, for figures, tables and layout.

This is a big one, and one step closer to closing the loop of academic writing. More polish is on the way, so stay tuned!

### Full Changelog

**Reviewer**

- Reviewer projects: Choose **Author** or **Reviewer** when you create or open a project. The two roles keep separate chats, comments and data, even for the same folder. Projects created before this release open as Author.
- One folder, one role: A folder can be open in only one role at a time. When it is open in the other role, Projects shows **Currently open as Author** or **Currently open as Reviewer**, and **Go to window** brings that window forward.
- Files to Review: A review can cover several PDFs, such as the paper, its appendix and its supplementary material. Choose them in **Files to Review**: add files from the searchable **Add file** box and drag them into order. The first file is the main paper and carries a **Main** tag. A project with no files chosen opens on this page, with **Add PDF** and drag and drop for a project without PDFs. Change the files later from **Configure files** in the file switch.
- Workspace: The paper is on the left and your writing is on the right. **Paper**, **Split** and **Review** choose what is shown, and the choice is remembered per project. Double-click the divider to restore equal widths. The sidebar is on the right and shows an Outline built from the PDF's bookmarks. **Open In** opens the file you are working on in another app.
- Duet and Artisan: Like Author, Reviewer has two modes. **Duet** is for writing the review with the assistant. **Artisan** is for working on your own project files without it. Each mode uses its own accent colour and theme, as in Author.
- Review sections: Duet guides you through **Summary**, **Strong Points**, **Weak Points**, **Questions**, **Feedback**, an optional **Other** section for anything else your review form asks for, and **Assessment**. Writing a Summary unlocks the other sections; clearing it locks them again and keeps their text. Each section shows **Not started**, **In progress** or **Done** in its title bar and in the sidebar, and arrows step to the previous or next section.
- Assessment: Score the paper on scales shown as cards. The fill runs from red through amber to green, and each scale has a justification you edit in place. Use **Edit scales** to rename, reorder, add or delete scales and to change their range and step, then **Save** or **Cancel**. Changing a range or step clears that scale's score and keeps its justification. Mark Assessment **Done** once every scale has a score.
- Full Review: A read-only page that collects your sections as you wrote them, leaving out an empty **Other** section. A marker beside each heading opens that section for editing. It shows **Partial** until every section has text and every scale has a score, and the hint lists what is still empty.
- Trace: A record of how the assistant was used: the share of your current text that came from accepted suggestions, how many suggestions you accepted, a row per section, and each accepted or declined suggestion next to your wording. Suggestions you have not decided on are listed as waiting. Open every section with **Expand all**, copy the statement, or see the full record of your chats at the end.
- Export and print: Export Full Review or Trace as Markdown, by default into the project folder. Trace can be exported at any time. Full Review can be exported once any section has text; the hint and a notice list what is still missing. Use **Print** on the Trace to print it or save it as PDF. Suggested file names include the round name and the export date, such as `trace-round-2-20261203.md`.
- Review rounds: Start a new round from the **Review** section, optionally keeping your scales. **Review rounds** lets you open, rename, export or delete earlier rounds. Comments and the files under review belong to the project and are shared by all rounds.
- Comments on the paper: Highlight and comment on PDFs with the same six colours and comment cards as Author. In Artisan, text files accept inline comments as in Author. Comments are shared by all rounds of a review and kept apart from the Author project on the same folder. Duet section texts do not take comments.
- Artisan: Read and edit your project files with the same Files sidebar and file viewers as Author. Create, rename, move and trash files; the PDFs under review and their folders are protected. Markdown files have the writing tools and a **Source** / **Preview** switch. Artisan also has Author's Git control, including conflict resolution. While a merge or rebase is in progress, Duet is unavailable.

**Reviewer assistant**

- Duet chat: Each section has its own chats in the same chat drawer as Author, with **Mini** and **Half** sizes, the chat selector, and pop-out. Archiving is not available for Reviewer chats. Duet offers the same agents as Author: Claude Code, Codex, Pi and Antigravity.
- Prompts: Once you have written something in a section, a compact bar offers **Check my draft**, which checks your text against the paper and explains any issues in chat. Using it opens the chat. **Suggest wording** asks for a rewrite that keeps your position and voice; you can also ask for changes in your own words.
- Reviewing suggestions: Suggested changes to a section appear in its editor, as an agent's draft does in Author. Accept or reject each change, edit the proposed text, or use **Accept All** and **Reject All**. If you kept typing while the assistant worked, a three-way view keeps your other edits. The section editor has a **Source** / **Preview** switch.
- Scope: The assistant works on its own copy of the papers' text and your review sections, not on your project folder. A section's chat changes only that section unless you ask about another. Changes to anything else are dropped, and a notice names the files.
- Free Discussion: Ask about the paper in a chat that is not tied to a section, from the first row of the Review list. Three prompts work on a passage selected in the paper: **Explain passage**, **Background** and **Find in paper**. Here the assistant declines to summarise or judge the paper, write review text, or suggest questions for the authors.
- Paper selections: Text you select in the paper, or in a section, appears as a badge in the chat by itself. **Send to chat** remains where a selection cannot reach the chat directly, such as a popped-out paper.
- References: The assistant cites the paper with small numbered references and a **References** list under its reply. Click one to open the cited page and underline the passage for a moment. If the passage cannot be found, the page opens and a notice says so.
- Instructions: Reviewer has its own **Global Instructions**, which by default ask the assistant to act as a second reader who looks for omissions, misreadings, overstatements and unsupported claims. In **Settings → Agent**, the **Prompts** section has **Author** and **Reviewer** tabs that switch the app instructions, Global Instructions and prompt library together.

**Projects and Author**

- New Project: One popup replaces the New Project menu. Name the project, choose **Folder**, **Overleaf**, **Git** or **Blank**, and choose Author or Reviewer before it opens. A folder dropped on Welcome opens the popup with that folder selected. **File → New Project…** and **File → Open Project…** open the same popup.
- Git cloning: Clone a repository from any Git host with the **Git** source. It uses the access Git already has on your computer and asks for a username and token only when an HTTPS host rejects it.
- Templates removed: The template library, its previews and the AI project brief are gone. New projects start from a folder, Overleaf, a Git repository or a blank document.
- Projects: **Recent Projects** on Welcome is now **Projects** and keeps every project until you remove it. Each row shows the project's role first, with a light grey **Author** or black **Reviewer** badge. **File → Open Recent Projects** still lists the ten opened most recently.
- Configure project: From a project's **Actions**, change its name or its folder, and see its role and stored data, with a link to **Settings → Storage**. The name is only how Catalex shows the project; the folder is not renamed. The window title and **Settings → Storage** use the same name. Changing the folder keeps the project's history, chats, comments and reviews.
- Moved folders: A project whose folder was renamed, moved or deleted outside Catalex shows **Folder not found**. Selecting it opens **Configure project** so you can choose the new location. Catalex asks before using a folder that contains none of the project's files, and Rewind records each folder change.
- Agent tools: Agents can view pages of a project's PDFs as images with the new `view_pdf` tool, for figures, tables and layout. `read_pdf` still reads their text.
- Review bar: When the open file is not one waiting for review, the navigator reads **Review N left** and the whole pill opens the first item. This applies to agent drafts and Git conflicts.
- Git conflicts: Conflicts between whole files show each version in its own workspace panel, three when there is a starting version and two otherwise, each of which can be expanded. PDF versions show their real pages. The grey box that repeated the starting version below the text conflict bar is removed.
- Narrow panels: File and image panel headers stay on one row; as the panel narrows, the shortcut hint, file details, fit buttons and finally zoom move into the panel menu.
- File switch: The file switch in the title bar is no wider than its list, so long paths are cut short, and its dividers are inset like those of other menus.
- Sidebar: Section actions, status icons and badges line up on the right edge. Nested rows step further in and are highlighted from their indentation, not across the whole width.
- Minimap: The minimap's window uses the look of a selected sidebar row instead of a grey block.
- Chat drawer: Switching from Artisan to Duet, the chat drawer rises and fades in, and the suggested prompts appear with it.

**Fixes**

- Fixed a comment coming back after being deleted right after typing next to it.
- Fixed a stray scrollbar after fitting a PDF or image to the panel's width or height.
- Fixed the per-change buttons in a two-way merge being hidden under the review bar when the change was on line 1.
- Fixed the PDF preview briefly rescaling while switching between Artisan and Duet.
- Fixed Reviewer projects being opened as Author, or a new empty Reviewer project being created, after an earlier Catalex version had rewritten the project list without roles.

## [0.4.0]

### TL;DR

New agent, new features, and a new look!

- Antigravity CLI is here! Happy writing with Gemini 4.
- A refreshed Modern theme that finally lives up to its name, in light and dark.
- Highlight and comment in six colors across the source editor, Markdown preview, and PDF.

### Full Changelog

- Appearance: Workspace panels share one look across the editor, previews, chat and Rewind, in both themes. Modern uses translucent window chrome over macOS vibrancy and solid panels; with Reduce Transparency on, it keeps the same design with opaque chrome.
- Focus mode: An expanded panel is solid in Modern, fading in step with the expand animation.
- Popups and dialogs: Modern menus, dropdowns and tooltips are translucent with a background blur; Classic light popups are more opaque. Every dialog uses the same look as the Git setup dialog in its theme.
- Diffs and merges: Agent proposals, Git conflicts (two-way and three-way), external changes and Rewind share one diff style: full-width chunk bands, rounded underlined word highlights on both sides, and the editor's selection inside read-only original text. Bands stay distinct in dark mode, and the change bar sits before the line numbers everywhere.
- Review bars: The review title lines up with the toolbar above it. In Classic, the review navigation in the tab row matches the file tabs.
- Search: Selecting text while the search bar is open shows the selection toolbar and comment bubble. The search bar slides open and closed like the comments and problems bars. Opening Replace puts the cursor in the Replace field; closing it returns to Find.
- Outline: The heading fold button shows its own hover highlight again.
- Agents: Use Google Antigravity CLI for interactive document chat and draft review. Enable Antigravity in Agent Settings after installing and signing in to `agy`, and pick an automatically detected model and its thinking level in chat, Agent Settings or onboarding.
- Agent permissions: Set the agent's tool permissions in the chat composer, Agent Settings or onboarding. The composer button shows both choices as overlapping icons, and paused chats show the writing permission for the draft you are continuing. Pi appears last in agent provider pickers.
- Highlights and comments: Choose from six colors, including Graphite, in the source editor, Markdown preview and PDF preview. Pick a color before choosing Highlight or Comment, recolor or remove a highlight from its toolbar, add a note to a highlight, or clear a comment's text to turn it back into a highlight.
- Review bars: Agent review and Git conflict bars share one layout. In narrow panels the navigator stays beside the title, buttons move to a second row, and shortcut badges hide when space runs out.
- Agent proposals: Jump to the first change in a new proposal while keeping your place in chat. Reopening the same proposal keeps your reading position.
- Reading position: Pop-outs open at your current reading position, and switching between source and preview in Full chat returns to the exact spot you left.
- Locate: In split view, double-click source text to locate and highlight the matching spot in the PDF or Markdown preview.
- Pop-outs: Pop-out windows stay open when you rename their file or its folder.
- Fixed Markdown and CSV preview pop-outs opening the project's LaTeX PDF.
- Fixed Locate highlights that stayed on screen in the Markdown preview.
- Fixed duplicate editor toolbars after renaming a file to a different type.

## [0.3.1]

### TL;DR

Just went through the ICLR rebuttal, and it's time to bring some upgrades!

- Set the LaTeX root folder and main file for each project, from the dropdown next to the Recompile button.
- Greatly speed up applying approved agent changes in large projects.
- Several performance improvements around comments.
- Redesigned built-in guidance for agents, cutting the prompt text the app adds by up to 25%.

One step closer to the one tool you need for writing your paper and your rebuttal!

### Full Changelog

- Agent guide: Agents now have a built-in guide to the app, with this user guide and a list of the settings only you can change, such as the LaTeX root folder and main file. Compile results name both and say whether you chose them. All three providers start from the same short instructions. Global Instructions are now empty by default, because the app already tells agents how it works; a default saved by an earlier release is cleared, and instructions you edited are kept. **Settings → Agent → App instructions** shows, read-only, what the app sends each provider.
- LaTeX root and main file: Choose the folder the compiler runs in and the document that is compiled in **Compilation options**, next to **Recompile**. The choice is saved per project, shared by the preview, other windows, and agent drafts, and follows renames. A missing folder or file is reported instead of compiling a different document.
- LaTeX root: A section file compiles with the root that includes it, and a non-LaTeX active file uses the project root instead of the first `.tex` file in the list.
- Agent drafts: No longer compile every finished draft before review or automatic apply. Compile errors appear in the preview as usual, and a failed compile no longer replaces the chat input. The agent can still compile with its own tool.
- Agent reviews: Applying a review decision no longer re-reads the whole project, so it stays fast in large projects. The draft view stays open between per-file decisions. Text you type in a draft file outside the agent's proposal is saved instead of discarded, and no longer makes a revision fail. A review shows the project's current version of files the agent did not change, including edits made while the agent worked.
- Agent comments: An agent can ask for a comment to be resolved once you accept the text it proposes for that file, instead of leaving it open after the review. It can also list the comments of the whole project in one call.
- Reconnecting comments: Comments on a PDF that was moved or renamed outside the app are found again by its content and keep their exact position. For a replaced PDF, each comment's quoted text is searched for again, and the dialog says how many could not be placed. Any readable text document can now be a reconnection target.
- Long papers: Comment highlights on the PDF and comment handles in the editor no longer stall the window on a long paper. One change to comments no longer makes every open view read the project's comments again.
- Memory: PDF comment selection and resize data are released when the interaction ends.
- Automatic history: A project that contains a nested Git repository now gets history snapshots, so agent runs can start and accepted changes get an undo point. History maintenance no longer runs after every snapshot once history is over its storage limit.
- Menus: A menu that loses its dialog releases keyboard and mouse input.
- File selection: Keep five recent files in stable rows above the remaining alphabetical list, with project-specific history preserved across windows and restarts.
- Markdown selections: Show preview text in the existing chat context badge, update and clear live selections, and retain pinned passages with their source file.

## [0.3.0]

### TL;DR

- Work much more comfortably in narrow window, with lots of components polished and redesigned.
- Search bar completely redesigned, and now supporting search in chat history.
- Expose essential controls to MacOS native menu.
- Various UI detail and animation refinements.

### Full Changelog

- Native menus: Access New File, recent projects, Save, PDF export, Find and Replace, formatting, comments, workspace views, panel expansion, pop-outs, and interface zoom. Menu state follows the focused panel, document type, and customized shortcuts across windows and restarts.
- About and updates: Show the app name and version in the native About dialog. Check for Updates opens Settings → About and shares the existing update check, including its busy state.
- Workspace sizing: Preserve usable pane widths and each project's preferred sidebar width as the window shrinks. Keep resize handles clear of source/preview navigation controls and fit header actions, comments, and minimaps into narrow panes.
- Chat sizing: Adapt composer controls to the available width while keeping typed slash commands and mentions available. Stabilize draft and question heights, scrolling, focus, and Mini/Half/Full transitions. Restore missing Half-mode chat history and preserve the preferred drawer height after temporary viewport limits.
- Chat actions and context: Open saved chats in pop-outs from shared context menus, and confirm before archiving. Attach selected document context to custom answers while an agent question is pending.
- Find: Use consistent info bars to search text and comments in the editor, Markdown, and PDFs, and search saved chat history. Preserve queries and options, route Find to the active pane, and keep PDF search through recompilation. Close search explicitly with its close control.
- Context menus: Keep keyboard and mouse input with the open menu, consume outside clicks when dismissing, and restore normal input afterward. Preserve the source row's highlight while its menu is open.
- Comments: Fit comment cards and navigation controls into narrow panes. Support Command+Enter for a new line and copy comment content. Keep Markdown comment creation in selection controls and the native Edit menu.
- PDF comments: Drag either endpoint to resize a standalone PDF highlight, with text snapping, live preview, undo/redo, and persistence across pop-outs and restarts. Include overlapping comments when sending selected PDF text to chat.
- Spell Check settings: Group spell-check controls in a dedicated tab. View and remove personal dictionary words, with changes synchronized across windows and saved after restart.
- Appearance: Apply Light, Dark, and System preferences to Electron's native interface. Match window backgrounds to the app theme during resizing and across windows.
- Navigation: Briefly highlight the destination after locating an editor or preview position. Restore pointer access to expanded panels during project transitions.
- Sidebar: Show unresolved human and agent comments alongside warnings and errors. Switch multiple indicators between stacked and separate layouts, with a saved app-wide preference and reduced-motion support.
- Project transitions: Animate opening and closing projects with staggered horizontal movement, revealing the returning project's row first. Respect reduced motion and recover from interrupted or failed navigation.

## [0.2.1]

### TL;DR

Better markdown preview support, for MathJax, richer HTML, and easier navigation.

### Full Changelog

- Markdown navigation: Follow links to headings, HTML anchors, and source lines. Use Jump back to return, dismiss it manually, or clear it by scrolling past the return position.
- File drag and drop: Insert relative file links into Markdown, with a caret showing where they will land. Renamed the sidebar action to “New File.”
- Richer rendering: Support sanitized HTML formatting and colors, plus language-aware code highlighting, including LaTeX. Fixed checklist markers in GitHub Light.
- Math engines: Choose KaTeX or MathJax per file and configure the default in Rendering settings. Preferences persist across windows and restarts. Wide MathJax equations scroll horizontally, and inline equations remain inline in PDF exports.
- Preview settings: Keep the menu open while making selections, with content-sized layouts and animated transitions. Show up to five recent Typora themes without reordering existing rows, and open the full theme list at the current selection.
- Theme previews: Show three outlined color squares for GitHub and Typora themes in both preview and settings menus, with neutral fallback colors.

## [0.2.0]

### TL;DR

- Expand workspace panels with a double-click on the header, or open them in a pop-out window with Option + double-click.
- Add comments and navigate with the minimap in PDF files.
- Access built-in prompts from the new prompt bar.

### Full Changelog

- Open editor, preview, and chat panels in synchronized native pop-out windows. Keep file windows pinned to their documents and reuse existing windows, including one LaTeX preview per root document.
- Expand panels across the workspace, with shared controls, discoverable header gestures, and smooth restore transitions.
- Send selected text, PDF passages, or whole files to the main chat or an open chat pop-out without submitting a prompt or replacing its draft. Identify PDF selections by document and page, including PDFs with the same name.
- Open files and saved chat sessions in pop-outs directly from sidebar context menus, preserving the main selection.
- Keep editor pop-outs synchronized through agent review, edits, decisions, project changes, and application restarts.
- Add comments to standalone PDF selections, with highlights, editing, resolution, pop-out synchronization, and restart persistence. Store comments separately without modifying PDF files, and disconnect them when the PDF bytes change.
- Let agents read standalone PDF pages and create, edit, resolve, reopen, or delete anchored comments using verified text and document fingerprints.
- Add floating document minimaps to standalone PDFs and LaTeX previews, with page navigation, draggable viewports, and comment markers. Share styling and the existing editor minimap setting.
- Give standalone PDFs the same panel-resize scaling as LaTeX previews, preserving reading position and manual zoom. Share PDF-style fit and percentage zoom controls with images, and remove image cropping.
- Add four built-in prompt suggestions: Improve writing, Fix issues, Review & comment, and Tighten layout. Support enable/disable controls and ordering in settings while retaining existing custom prompt data for future customization support.
- Collapse prompt suggestions automatically for standalone PDFs, images, and binary files. Pinning keeps them open; manual expansion choices last until the active file or chat changes.
- Keep PDF comment creation in the floating selection toolbar and remove its duplicate right-click action. Align shared navigation controls and panel header buttons.
- Find installed Homebrew ICU libraries reliably when building the macOS native helper.

## [0.1.1]

- Prioritize exact conference matches in the deadline picker, with highlighted search text and separate exact and fuzzy result sections.
- Stop a running compilation from the compile button or compilation menu while preserving the last published PDF and source mapping.
- Automatically update the Homebrew tap after publishing a stable macOS release.

## [0.1.0]

The first stable release of Catalex, a free, local-first LaTeX writing workspace for Apple Silicon Macs.

### Changes

- Developer ID signed for the macOS app. No quarantine flags anymore.
- Includes the writing workspace, Claude Code, Codex and Pi integrations, isolated agent drafts, PDF preview, local compilation, Git sync, and edit recovery introduced in the public beta.

### Install

Requires macOS 13 or later on Apple Silicon. Download `Catalex-0.1.0-arm64.dmg`, open it, and drag **Catalex.app** into **Applications**.

Install LaTeXmk through [MacTeX](https://tug.org/mactex/mactex-download.html) or another TeX distribution for local compilation. The onboarding wizard checks compiler and agent availability.

## [0.1.0-beta]

The first public beta of Catalex, a free, local-first LaTeX writing workspace for Apple Silicon Macs.

### In this beta

- A focused writing workspace with integrated agent conversations and PDF previews.
- Local LaTeXmk compilation with your existing TeX installation.
- Claude Code, Codex, and Pi support using your installed agents, subscriptions, and skills.
- Agent changes prepared in isolated worktrees for your review before they are applied, with agent comment creation and resolution.
- Local edit recovery and an in-app Git GUI for syncing project files with Overleaf or GitHub.
- Update notifications for newer beta and stable releases, with manual installation and remembered per-version skips.

### Install

Requires macOS 13 or later on Apple Silicon. Install LaTeXmk through [MacTeX](https://tug.org/mactex/mactex-download.html) or another TeX distribution for local compilation. An onboarding wizard will check your latex compiler and agent availability when you first open Catalex.

Download the "Catalex-0.1.0-beta-arm64.dmg" below, open it, and copy `Catalex.app` to Applications.

**This is not yet signed so macOS may block it on first launch. You can remove its quarantine flag with terminal command:**

```sh
xattr -dr com.apple.quarantine /Applications/Catalex.app
```

This applies only to Catalex and does not disable Gatekeeper system-wide.

You can also [build Catalex from source](https://github.com/Catalex-app/Catalex/blob/main/docs/development/setup.md). Bug reports and feedback are welcome as we refine the beta.

### Current limitations

- Apple Silicon Macs only.
- Local-first, without live multi-user collaboration. Use Git to share project changes.
- Comments stay in Catalex and do not sync to Overleaf or GitHub.
- Updates require a manual download and installation; automatic installation and restart are not enabled.
