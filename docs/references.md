# References

Keep using the `.bib` files already in your project, or enable Zotero per project to browse, cite, merge references into a `.bib` file, and let agents search verified entries. Catalex's Zotero integration is read-only: it never modifies your Zotero library or uploads your manuscript to Zotero.

## Connect Zotero

- **Zotero Desktop (recommended, local and offline):** Catalex connects automatically to Zotero 7+ through its local API (`http://127.0.0.1:23119`) without signing in. In Zotero, turn on **Settings → Advanced → Allow other applications on this computer to communicate with Zotero**. If **Better BibTeX** is installed, Catalex detects it automatically and uses its citation keys and BibTeX export.
- **Web API key (optional fallback):** When Zotero Desktop is not running, you can add a read-only Zotero Web API key from Zotero's API key settings page. In Reviewer mode, Catalex uses only the local Zotero API and never contacts the Web API.

The Zotero connection is optional and stays on this machine; editing and compiling do not require it.

## Enable Zotero and choose a project scope

Turn **Zotero** on or off per project from the sidebar's Zotero header without disconnecting your global Zotero setup. When Zotero is off for a project, the sidebar section stays collapsed, no syncing runs, and agent sessions receive no Zotero tools or Zotero prompt guidance.

Each project has its own **Scope**:

- **All Zotero** searches across My Library and all available Group Libraries.
- **Custom scope** narrows syncing, Quick Cite, and agent searches to any combination of **Libraries** (My Library and Group Libraries), **Collections** (including nested subcollections), and **Tags**.

## Target `.bib` and non-destructive syncing

Catalex selects an existing `.bib` file in your project (such as `references.bib`) as the **Target `.bib`**, or lets you choose or create one. Syncing merges Zotero entries in place without discarding your `%` comments, `@preamble`, `@string`, or manual entries, and tracks renamed citation keys cleanly.

Your `.bib` file remains an ordinary project file, so it travels through [Git or Overleaf](sync-and-recovery.md) as usual.

## Quick Cite, Attach to chat, and Agent tools

- **Quick Cite & Browse** opens a searchable view pre-filtered to your project scope (with a toggle for all of Zotero). You can inspect abstracts, notes, and PDF highlights, insert `\cite{...}` while merging entries into your target `.bib`, open items in Zotero, or **Attach to chat** to include a verified reference in your prompt.
- **Agent Zotero tools:** When Zotero is enabled for the project, Catalex automatically gives agents three read-only tools (`zotero_browse`, `zotero_search`, and `zotero_get_item`) so they search your project's Zotero scope first and pull verified BibTeX, abstracts, notes, and PDF annotations instead of inventing citations.
