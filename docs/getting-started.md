# Getting started

Catalex currently supports Apple Silicon Macs. Onboarding checks your tools when you first open the app; you can write without connecting an agent.

## Prepare LaTeX

For local compilation with LaTeXmk, install [MacTeX](https://www.tug.org/mactex/mactex-download.html), the macOS distribution of [TeX Live](https://www.tug.org/texlive/). If you already have a working installation, keep using it.

With [Homebrew](https://formulae.brew.sh/cask/mactex-no-gui):

```sh
brew install --cask mactex-no-gui
```

This installs the TeX tools without the extra GUI apps. The full distribution is several gigabytes, so allow time for the download and installation. Reopen Catalex afterward so setup can detect it.

## Open a project

Download the latest release for Apple Silicon Macs from [GitHub Releases](https://github.com/Catalex-app/Catalex/releases). Open the DMG, drag **Catalex.app** to **Applications**, then launch Catalex and follow the onboarding checks.

Version 0.1.0 is signed with Developer ID and notarized by Apple; no Gatekeeper bypass is required. You can also [build Catalex from source](development/setup.md).

**New Project** on Welcome opens one popup: name the project, choose its source, and choose whether to open it as **Author** or [**Reviewer**](reviewer.md). **Folder** opens an existing project, **Overleaf** imports one through its [Git connection](sync-and-recovery.md#overleaf), **Git** clones a repository from GitHub or any other Git host, and **Blank** starts an empty document. Dropping a folder on Welcome opens the same popup with that folder selected. **File → New Project…** and **File → Open Project…** open it from any window.

For a folder you open, the name is only how the project is listed under **Projects** on Welcome. That list keeps every project until you remove it; **File → Open Recent Projects** shows the ten opened most recently. For a project Catalex creates, it is also the name of the new folder. To change the name later, use **Configure project** in the project's **Actions**. This changes only how the project is shown in Catalex; the folder keeps its name and place. The same popup shows the project's role, folder and stored data, with a link that opens it in **Settings → Storage**.

If you rename or move a project's folder outside Catalex, Welcome shows **Folder not found** for it. Select the project, or open **Configure project**, use **Choose** next to the folder, pick its new location and save. The project keeps its history, chats, comments and reviews. Close the project in every window first; a folder that is already a project in the same role cannot be chosen. A chat started before the move may need a new agent session.

If the folder you choose has none of the files the project had, Catalex asks before using it, because the project's history, chats and comments would then apply to different files. Rewind records each folder change as its own entry, without changing any files.

**Git** uses the access Git already has on this computer, such as saved credentials or SSH keys. If an HTTPS host rejects it, Catalex asks for a username and access token and saves them with your Git credential helper.

Your project remains a folder of ordinary files. Keep its source, bibliography, images, and included files together; you can continue using other editors with the same folder. New projects use `~/Documents/Catalex` when no earlier project location is available.

## Connect an agent

Install and sign in to Claude Code, Codex, or Pi locally, then check **Settings → Agent**. Catalex uses your existing agent account and configuration. See [Working with agents](agents.md#connect-an-agent) for provider setup.

Start with [Your workspace](workspace.md), or open a file and begin [writing](writing.md).

## Install updates

Catalex checks [GitHub Releases](https://github.com/Catalex-app/Catalex/releases) once at launch and every 24 hours while running. After sleep, it checks if due. Use the refresh icon in **Settings → About** to check immediately. The welcome and project sidebars share the same update state. When an update is available, an **Update** button appears between Settings and the appearance control. It opens **Settings → About**, where **Install update** opens the release page so you can download and install it manually. **Skip this version** hides that version’s sidebar prompt, including after a restart. Refresh keeps that version skipped; newer versions will still be shown. **View release** opens a skipped version’s release page without clearing the skip. Automatic installation and restart are currently disabled.

Beta builds check for newer beta and stable releases; stable builds check for stable releases only. Draft releases are ignored. Downloads currently support Apple Silicon Macs.
