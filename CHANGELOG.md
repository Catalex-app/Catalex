# Changelog

## [0.6.0]

### TL;DR

One last big update for 2026, thanks to the Christmas resets from Codex and Antigravity :)

Catalex is now reorganized a bit under the hood, bringing Zotero citation integration, a brand new extension system, and a redesigned Settings window.

- **Zotero citation integration:** Connect to your local Zotero app (or Web API), press `⌘⇧K` to search and add citations into your `.bib` files without losing manual edits, use `\cite{` autocomplete as you type, and let Author agents read references from the libraries you turn on.
- **Extensions:** Turn built-in extensions (Zotero, Spell Check) on or off and install local extensions with their own sidebar panels and agent tools in **Settings → Extensions**.
- **Redesigned Settings:** Settings and Onboarding are reorganized with cleaner controls and consistent styling across light and dark mode.
- **Agents, editor, and fixes:** Update agent CLIs in one click right from the app, see a moving bar in the gutter while an agent edits a passage, keep selection badges synced as you edit, and fixed linking remotes on freshly initialized Git repos.

### Full Changelog

**Zotero and citations**

- Local and Web Zotero: Connects to Zotero's Local API with automatic Better BibTeX detection and optional Zotero Web API fallback. Scope each project to all of Zotero or specific libraries, nested collections, and tags.
- Cite dialog (`⌘⇧K`): Search, filter, inspect abstracts, notes, PDF highlights, and BibTeX, open items in Zotero, attach references to chat, or insert `\cite{...}` into your active `.tex` or Markdown file.
- Safe `.bib` merging: Keeps comments, `@preamble`, `@string`, and manual entries intact, lets you choose Skip or Update for duplicates, and creates a `[zotero]` Rewind checkpoint with one-click Undo.
- Editor `\cite{` autocomplete and hover: Suggests matches grouped by local `.bib` files and Zotero results, and hovering a citekey shows its entry with a link to jump straight into the `.bib` file.
- Agent reference tools: When Zotero is turned on for an Author project, agents can browse, search, and read items in your chosen scope. Attached references appear as badges in chat.

**Extensions**

- Extensions Manager (**Settings → Extensions → Manage**): Toggle built-in extensions (Zotero, Spell Check) and install, review diffs, update, or remove local extensions with integrity verification.
- Custom panels and settings: Local extensions can add sidebar panels, settings, and stored secrets, and you can reorder extension panels in the sidebar separately for Author and Reviewer.
- Agent tools: Run local MCP tools from enabled extensions, with master and per-tool switches in Settings.
- Authoring Kit: Export starter extension templates and copy authoring instructions from Settings.

**Settings and UI**

- Settings and Onboarding: Grouped Settings into **General**, **Extensions**, and **System**, added visual Appearance pickers, a live Welcome Cat preview in **Settings → Cat**, a redesigned Storage bar, and a stepped Solarize slider.
- Controls and alignment: Unified keyboard shortcut badges and focus outlines across Settings, sidebars, menus, and review bars, and balanced light/dark diff line counts (`+N −M` with true minus signs).

**Agents and editor**

- CLI updates and provider icons: Added official icons for OpenAI, Claude, Antigravity, and Pi, added Antigravity to Welcome Environment, and added background version checks with one-click CLI updates (Homebrew, npm, or native).
- Selection badges and Prompt Library: Live editor selections and pinned unsent badges now track edits and partial review changes across main and pop-out windows (dropping spans that get deleted), sent selections clear automatically, and Prompt Library actions share the chat composer's readiness checks and attachments.
- Agent-work indicator: A moving bar in the left editor gutter (and a minimap marker) shows where an agent is working, with a reserved gutter lane so line numbers do not shift.

**Fixes**

- Fixed linking empty or existing remotes during initial **Set up Git** on a newly initialized repository before the first commit.
- Fixed Solar Mode disappearing during Project ↔ Welcome transitions and missing in pop-out Editor, PDF, and Chat windows.
- Fixed background CLI update subprocesses occasionally interrupting the desktop service pipe.

## [0.5.2]

### TL;DR

Much better support for large projects, along with a round of smaller fixes to make Catalex feel more reliable and robust.

- **Fast, lightweight large-file handling:** Agent drafts (Author and Reviewer) and LaTeX builds now use APFS zero-copy cloning on macOS, and files over 8 MB stay outside automatic History so snapshots stay small and fast.
- **Large files are still protected, and PDFs stay smooth:** Even in auto-apply mode, agent changes to files over 8 MB pause for explicit review (with a clear Rewind note), compiled PDFs stream from disk, and the editor guards against freezing on huge text files.
- **A more polished navigation experience:** Fixed Split-view scroll jumps, missing PDF locate highlights, and comment-handle drag misses. Also, hover tooltips no longer block clicks!

### Full Changelog

**Large files and performance**

- Zero-copy cloning: Agent drafts, concurrent multi-tab workspaces, Reviewer mirrors, and LaTeX build staging use APFS copy-on-write cloning on macOS, with a bounded streaming fallback on copy-only volumes.
- Automatic History (8 MB limit): Files over 8 MB are excluded from local History snapshots. **Rewind** leaves them unchanged on disk, marks them **Skipped** with a hover explanation, and lists skipped large files before restoring.
- Manage automatic history: Added a dedicated expandable **Files over 8.0 MB** section, aligned the dialog to Catalex's shared smooth resize layout, and refined the storage bar in light and dark themes.
- Agent file review: Even when auto-apply is enabled, agent changes to files over 8 MB always pause for explicit **Accept** or **Reject**, showing a **Cannot undo in Rewind** (or **Outside History**) note while preserving file permissions and crash-safe settlement recovery.
- Editor and PDFs: Compiled PDFs load from file-backed snapshots instead of copying raw bytes over IPC, Reviewer PDF extraction enforces page and byte bounds, and the text editor caps live loading at 4 MB (with **Open Anyway** for 1–4 MB files, whole-file review for 4–8 MB drafts, and automatic refresh when files grow or shrink externally).
- Git and LaTeX: Git status, gutter baselines, and conflict detection inspect large files without mutating `.git/index` or loading oversized blobs, large whole-file conflicts resolve via native streaming Git checkout, and LaTeX staging preserves valid in-project file symlinks and prebuilt `.bbl` bibliographies.

**PDF, comments, and polish**

- Split view reading position: Reopening Split view from PDF keeps both the PDF and editor in place across late line-wrap reflows instead of drifting to another page.
- PDF locate and comment centering: Locating a passage while a PDF is still loading keeps its highlight, deferred scroll events no longer dismiss arrival highlights, and switching from Split during a build now centers the selected comment once the PDF returns.
- Comment range handles: Handles stay in place across editor updates instead of briefly disappearing and turning drags into text selections.
- Tooltips: Shared hover tooltips are now click-through so they never swallow clicks on nearby buttons or tabs.

**Agents and settings**

- Antigravity permissions and models: Default **Approve for me** now auto-approves Catalex's own tools without needing to toggle the permission picker first; blank model selections display **CLI default**, and unavailable saved models prompt you to choose an available model instead of silently falling back.
- Multi-tab chat isolation and live defaults: Queued prompts, `/compact`, forked chats, paused chat restores, and saved session metadata keep each tab's own model and effort settings; paused drafts keep their **This draft** writing-mode label visible while typing follow-ups; changing default provider, model, or thinking level in Settings updates open unsent new chats immediately.
- Verification and storage details: Agent LaTeX verification now uses the LaTeX installation selected in Settings, and closed-project History budget notifications accurately state that cleanup runs on the next snapshot.

## [0.5.1]

### TL;DR

Enough big leaps in features for now. From here on, the focus is on polishing details and performance.

- **Antigravity** is much better supported: it shows your usage limits, and it no longer asks you to approve Catalex's own tools again and again.
- Several fixes ported from [PR #3](https://github.com/Catalex-app/Catalex/pull/3) make synced scrolling smoother and the sidebar buttons more robust.
- **Math previews** as you type in Markdown.
- Catalex can now **update itself**. After 0.5.1, you no longer need to download new versions from GitHub Releases.

By the way, GPUI is getting a lot of attention, but after some pilot comparisons I'm staying with Electron for now. Catalex's editor, PDF view and math rendering are built on web technology, which GPUI can't host well, and the heavy work already runs in Rust. Electron still has plenty of headroom, so expect performance improvements in the coming updates.

### Full Changelog

**Updates**

- From 0.5.0: Install 0.5.1 by hand one last time. After that, updates arrive in the app.
- In-app updates: The **Update available** button now downloads the update, shows progress and the time left, and turns into **Restart to update**. Restarting saves your work and pauses running agents, like quitting does. A downloaded update also installs the next time you quit.
- Automatic downloads: **Download updates automatically** in **Settings → About** is off by default.
- Skipping: Right-click the update button to skip a version or view its release. **Undo skip** in **About** brings a skipped version back.
- What's new: After an update, a note offers the release notes of the installed version. The version number in **About** opens its release page.
- Homebrew: The cask now leaves updating to the app.

**Editor and comments**

- Math preview: Editing a formula in Markdown source shows a rendered preview of it.
- Opening a comment: The editor no longer jumps. The selected text stays where it is, and the editor glides only when the comment box would be hidden, for example under the chat drawer.
- Comment badges: Clicking a badge glides to its card.
- Find: Stepping through matches in long documents is faster.

**PDF and layout**

- Reading position: The PDF keeps its place when the sidebar opens or closes and when you drag the divider.
- Scroll sync: The editor and the PDF stay in step while scrolling.
- Sidebar: The workspace stays still while the sidebar slides, and the Home and sidebar buttons stay in one place.
- Chat Find: Finding in a chat that opens from collapsed now lands on the match.

**Agents**

- Antigravity: Works with the current Antigravity CLI and supports `/compact`. It no longer asks for approval of Catalex's MCP tools every time.
- Usage: Antigravity usage limits appear in the model selector. Usage is remembered between launches and refreshed only when needed, and its groups can be folded.

## [0.5.0]

### TL;DR

On the flip side of writing a paper is… reviewing!

Catalex now has a Reviewer mode! It builds on the method and principles of [*Sustaining Peer Review in AI-Native Academia* (NeurIPS 2026)](https://openreview.net/forum?id=6gp5uCR2S5), a great work by my labmate Sihang Zhao.

- New **Reviewer** role: read the paper next to your review, write it section by section, and score it on your own scales.
- In **Duet**, an assistant checks your draft against the paper, suggests wording you accept or reject change by change, and cites the passages it relies on.
- **Trace** records how you used the assistant, so you can export it in one click for a conference's AI use disclosure. **Full Review** collects your sections for the review form.
- One **New Project** popup, and a **Projects** list that keeps every project.

**This is a big and exciting update, bringing us one step closer to closing the loop of academic writing. More polish is on the way, so stay tuned!**

### Full Changelog

**Reviewer**

- Roles: Open a project as **Author** or **Reviewer**. Each role keeps its own chats, comments and data, and a folder can be open in only one role at a time. Existing projects open as Author.
- Files to Review: Review one or more PDFs, such as the paper, its appendix and supplementary material.
- Workspace: The paper and your review sit side by side, with **Paper**, **Split** and **Review** views and an outline from the PDF's bookmarks.
- Modes: **Duet** is for writing the review with the assistant. **Artisan** is for editing project files without it, with the same file tools and Git control as Author.
- Sections: Write **Summary**, **Strong Points**, **Weak Points**, **Questions**, **Feedback**, an optional **Other**, and **Assessment**, each marked Not started, In progress or Done.
- Assessment: Score the paper on scales you can rename, reorder, add or remove, each with a justification.
- Full Review and Trace: **Full Review** shows the whole review on one page. **Trace** lists the suggestions you accepted or declined and how much of your text came from them. Export either as Markdown, or print the Trace.
- Rounds: Start a new review round, optionally keeping your scales, and reopen earlier rounds.
- Comments: Highlight and comment on the paper as in Author. Comments are shared by all rounds.

**Reviewer assistant**

- Duet chat: Each section has its own chats, with Claude Code, Codex, Pi or Antigravity.
- Prompts: **Check my draft** checks your text against the paper. **Suggest wording** rewrites it in your voice.
- Suggestions: Accept or reject proposed changes in the section editor, as with agent drafts in Author. The assistant edits only your review, never your project files.
- References: Replies cite the paper with numbered references that open and underline the cited passage.
- Free Discussion: Ask about the paper outside any section, with prompts to explain a passage, give background or find something in the paper. Here the assistant does not judge the paper or write review text.
- Instructions: Reviewer has its own Global Instructions and prompt library, under **Settings → Agent → Prompts**.

**Projects and Author**

- New Project: Redesigned popup for selecting the project source (**Folder**, **Overleaf**, **Git** or **Blank**) and choosing the role. The template library is removed.
- Projects: The **Projects** list on Welcome no longer has a 10-entry limit.
- Configure project: Rename a project or point it to a moved folder. History, chats, comments and reviews stay with it.
- PDF pages as images: Agents can view PDF pages with the new `view_pdf` tool, for figures, tables and layout.
- Git conflicts: Whole-file conflicts show each version in its own panel, with real pages for PDFs.
- Polish: Narrow panel headers stay on one row, and the file switch, sidebar, minimap, review bar and chat drawer are refined.

**Fixes**

- Fixed a deleted comment coming back after typing next to it.
- Fixed a stray scrollbar after fitting a PDF or image to the panel.
- Fixed two-way merge buttons hidden under the review bar for changes on line 1.
- Fixed the PDF preview rescaling when switching between Artisan and Duet.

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
