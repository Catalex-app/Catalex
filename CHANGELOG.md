# Changelog

## [Unreleased]

- Fixed a comment returning after being deleted right after typing next to it.

- In Reviewer’s Artisan mode, text files accept the same inline comments as in Author, kept with the review’s paper comments.

- In Reviewer’s Artisan mode, Markdown files have the writing tools and a Source / Preview switch in the editor header, which shrinks to a compact menu on a narrow panel.

- In Reviewer’s Duet mode, text selected in the paper appears as a badge in the chat by itself. Badges animate as in Author, preview their passage on hover, and **Send to chat** remains only where a selection does not reach the chat on its own, such as a popped-out paper.

- Reviewer’s **Free Discussion** has three predefined prompts for a passage selected in the paper: **Explain passage**, **Background** and **Find in paper**. The assistant there declines to summarize the paper, judge it, write review text or suggest questions for the authors.

- Reviewer’s Duet mode has an optional **Other Comments** stage for anything else your review form asks for.

- Duet **Trace** shows how many suggestions were accepted and how many of their words remain. Section rows compare wording shares and open to show decisions and wording. The copied statement and Markdown export include the word counts.

- Duet **Full Review** and **Trace** have separate sidebar rows. Full Review includes the reviewer’s current wording, including drafts under discussion. Both records export once every text section has content and every Assessment scale has a score. The suggested filenames include the round name and local export date, with dates compacted to `YYYYMMDD`.
- Edit all Duet Assessment scales from the panel header. Use **Add scale** at the bottom of the list, then **Save** or **Cancel** in the bar below the header. Rename or reorder scales, change ranges or steps, and confirm deletions in the draft. Range and step changes clear that scale's score and keep its justification. Cards have more space between them, and score fills run from red through amber to green. Click a justification to edit it in place, and mark Assessment **Done** from the title bar once every scale has a score.
- Start a fresh Duet review round, optionally keeping the reviewed files and scales. Reopen, rename, delete, or export earlier rounds from **Review rounds**.
- Duet uses shorter Reviewer instructions. Its text stages start with **Check my draft**. Open chat to also use **Suggest wording**. After a failed response, send the prompt or message again. New chats in a stage with history keep the drawer in Mini or Half with the composer ready.
- Reviewer’s Duet mode shows stage status in the title bar and sidebar. Enter Summary text to unlock later stages. Clearing Summary locks them again and preserves later work.

- Use Rewind and save local checkpoints from the Reviewer title bar in Duet and Artisan.

- Open a folder in one window at a time. When it is open in the other role, Projects shows **Currently open as Author** or **Currently open as Reviewer** and offers **Go to window**.

- Use the same editable Files sidebar in Author and Reviewer. Reviewer can create, rename, move and trash items, with reviewed PDFs and their parent folders protected in the tree. Reviewer also uses the shared Comments section and standard-height Duet stage rows.

- Read project files, write notes and add comments in Reviewer’s Artisan mode. Assistant chat is available in Duet.

- In Reviewer, switch between the PDFs under review on the left. Open other files on the right in Artisan, with editable text and the same file viewers as Author. Paper, Split, and Review remember their setting per project.
- In Reviewer, the workspace uses the full content width when the sidebar is hidden. Paper, Split, and Review slide to just before **Open In**. Double-click the Split divider to restore equal pane widths.
- In Reviewer, find Home on the left and panel titles at each panel's start. Use **Open In** beside the sidebar toggle to open the project or the active Artisan writing file.
- Switching between Duet and Artisan animates the right pane while the reading PDF keeps its zoom. Leaving Duet closes its chat drawer before the pane moves. Returning to Duet makes the drawer rise and fade in before the composer enters. Author uses the same entrance when switching from Artisan to Duet.
- Suggested prompts appear with the chat drawer when switching modes in Author and Reviewer.
- Choose Author or Reviewer Global Instructions in Agent Settings. Reviewer instructions give Duet requests the second-reader stance. Duet reply rules are built into the app.
- Open paper passages from linked violet references in Reviewer replies in Duet. Click an inline number or its References badge to open the cited page and temporarily underline the passage.
- Review several files in a Reviewer project, such as the paper, its appendix and its supplementary material. A new review opens the **Files to Review** popup to add files with a searchable **Add file** box and drag them into order; the first is the main paper and carries a **Main** tag. The left file switch shows these files in order, with **Configure files** pinned at the bottom to change or reorder them later, which was not possible for the single main PDF before. Duet assistance still reads the main paper only.
- Limit the width of the title-bar file list so long paths are cut short, and inset its dividers like those of other menus.
- Show **Folder not found** in Projects for a project whose folder was renamed, moved or deleted outside the app, checked when Welcome appears and when the window regains focus. Selecting it opens **Configure Project** to choose where the folder is now, instead of failing to open.
- Ask before pointing a project at a folder that has none of its files, and record each folder change as an entry in Rewind.
- Keep Reviewer projects recognised after another Catalex version has rewritten the project registry without roles. Each project's own saved role now decides, so the earlier reviews for a folder open again instead of a new empty Reviewer project being created, and **Settings → Storage** lists every project instead of stopping at "Project role does not match its storage registry". Extra Reviewer projects already created for one folder are marked **Duplicate** there.
- Leaving a Reviewer project now returns to Welcome with the same transition as an Author project, and opening one hands off from its row in the same way.
- Configure a project from **Actions** in Projects: change its name or its folder, and see its role and stored data, with a link that opens that project in **Settings → Storage**. Changing the folder keeps the project's history, chats, comments and reviews, for a folder renamed or moved outside the app. The name is an alias: the folder is not renamed, and the Author and Reviewer projects for one folder have separate names. The window title and **Settings → Storage** show the same name.
- Rename Recent Projects on Welcome to **Projects** and keep every project there until you remove it, instead of only the last ten. **File → Open Recent Projects** still shows the ten opened most recently.
- Replace the New Project menu with one popup: name the project, pick Folder, Overleaf, Git or Blank, and choose Author or Reviewer before it opens. A folder dropped on Welcome opens the popup with that folder selected instead of asking for the role afterwards, and the name you give an opened folder is the one shown in Projects. **File → New Project…** and **File → Open Project…** open the same popup.
- Clone a repository from any Git host with the new **Git** source. It uses the access Git already has, and asks for a username and token only when an HTTPS host rejects it.
- Remove the template library, its previews and the AI project brief. New projects start from a folder, Overleaf, a Git repository or a blank document.
- Lay out Reviewer’s Duet stages as stacked cards. The shared chat drawer floats inside the editor card, and you can scroll the last lines of writing above it. New conversations start in Nano with prompts and model selection, and expand to Half when you use a prompt. Duet includes the current stage's text automatically and shows badges for selected passages and other attachments.
- Refine reviewer stages with separate conversations per stage, shared author chat layouts and workspace transitions, autosaving point and feedback editors, and sidebar point creation and deletion. Split review and deliberation-trace views.
- Add reviewer projects with a shared PDF workspace, guided Human-AI Deliberation, PDF comments and citations, human assessment, and review and deliberation-trace exports. Reviewer data remains separate from author projects, and Home returns to Welcome in the same window.
- Give author and reviewer projects separate identities for the same folder, preserve older projects as Author, and show the saved role in Projects.
- Move Role before Title in Projects and distinguish Author and Reviewer with light gray and black badges.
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
