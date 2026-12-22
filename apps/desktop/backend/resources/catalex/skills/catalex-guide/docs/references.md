# References

Zotero is available in Author projects. You can keep using your project's `.bib` files without Zotero, including when editing and compiling offline. Catalex reads your Zotero library without changing it or uploading your manuscript.

## Connect Zotero

- **Zotero Desktop** connects locally through the Zotero 7+ API (`http://127.0.0.1:23119`) without signing in. If the source shows **Offline**, check that Zotero Desktop is open and the local port matches **Settings → Extensions → Zotero** in Catalex. In Zotero, turn on **Settings → Advanced → Allow other applications on this computer to communicate with Zotero**. Catalex can use **Better BibTeX** for citation keys and exports when the plugin is installed.
- **Web API** provides an optional fallback when Zotero Desktop is unavailable. To use it, enable **Web API** in **Settings → Extensions → Zotero** and add a read-only key from Zotero's API key settings page.

## Enable Zotero and choose a project scope

Enable Zotero in **Settings → Extensions → Manage**, then expand **Zotero** in the sidebar and turn on **Enable Zotero** for this project. Turning it off for one project leaves your connection intact and removes syncing and Zotero tools from that project.

Each project has its own **Scope**:

- **All Zotero** searches across My Library and all available Group Libraries.
- **Custom scope** narrows syncing, Quick Cite, and agent searches to any combination of **Libraries** (My Library and Group Libraries), **Collections** (including nested subcollections), and **Tags**.

## Target `.bib` and non-destructive syncing

Catalex selects an existing `.bib` file in your project (such as `references.bib`) as the **Target `.bib`**, or lets you choose or create one. Syncing merges Zotero entries in place without discarding your `%` comments, `@preamble`, `@string`, or manual entries, and tracks renamed citation keys cleanly.

Your `.bib` file remains an ordinary project file, so it travels through [Git or Overleaf](sync-and-recovery.md) as usual.

## Quick Cite, Attach to chat, and Agent tools

### Quick Cite and Attach to chat

Check the draft's existing `.bib` files first. If the paper is already there, reuse its citekey in `\cite{...}` to avoid a duplicate entry. For a new paper, open **Cite & browse**. Quick Cite searches the project scope first. You can expand the search to all of Zotero, inspect abstracts, notes and PDF highlights, and insert a citation while merging the entry into the target `.bib`. Use **Attach to chat** to share a reference with the agent.

### Agent tools

With Zotero enabled, the Author agent has three read-only tools by default. Turn each tool on or off in **Settings → Extensions → Zotero → Agent Tools (MCP)**.

- `zotero_search` searches the project scope by default. The agent can use `scope: "all"` if the paper is missing from that scope.
- `zotero_browse` lists libraries, collections and tags. Its optional `targetBibPath` should match the bibliography the draft uses.
- `zotero_get_item` retrieves abstracts, notes, highlights and BibTeX. Check the metadata before citing, especially for generated `@misc` entries or titles marked `Untitled`. When the paper text is needed, `includeFulltext: true` requests it. Text may be unavailable or truncated at 12,000 characters.

The agent should reuse existing citekeys and report missing papers or connection problems. If Zotero is offline, check whether Zotero Desktop is open before retrying.
