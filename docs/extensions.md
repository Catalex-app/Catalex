# Extensions

Open **Settings → Extensions → Manage** to turn extensions on or off. Enabled extensions appear below **Manage** with their own settings. Turning one off hides its settings and sidebar panel. Your preferences stay saved.

## Built-in extensions

Turn on **Zotero** to [connect your library](references.md), choose a scope in each Author project, and manage its agent tools under **Agent Tools (MCP)**. Turn on **Spell Check** to configure the dictionary and spelling options.

## Sidebar order

In **Manage → Sidebar Order**, choose **Author** or **Reviewer**. Workspace sections stay at the top. Drag an enabled extension below **Comments** to change its position, or focus its row and press ↑ or ↓. Each tab saves its own order. Disabling an extension keeps its place.

An extension can declare one to three roles. `author` and `reviewer` enable sidebar panels and MCP tools in the corresponding projects. `welcome` is reserved for future Welcome screen features. It has no sidebar or project tools.

## Install a custom extension

1. Choose **Install from folder** under **Installed**. Select the folder containing `extension.json`. Catalex checks the files without running them.
2. Review the roles, capabilities and files. A local MCP server can run as your user account and access files and the network. Check the command, arguments, environment and server code before trusting it.
3. Choose **Install**, or **Install & Trust** for an extension with a local server. Open the extension's settings to enter preferences and secrets.

Catalex keeps an installed copy. Edit the original folder, then choose **Update** in Manage and review the changes before confirming. The review lists saved secrets by field ID. Updates keep secrets for matching secret fields and delete those for removed fields or fields that are no longer secret.

Changes made directly to the installed copy invalidate trust. Reinstall from a trusted folder to restore it. Removing an extension deletes its settings and saved secrets.

## Agent Tools (MCP)

Opening a trusted extension’s settings starts its local server to discover tools if the list is empty. Use **Refresh tools** to check again. Under **Agent Tools (MCP)**, turn on **Expose tools to agents**, then turn on each tool you want agents to use. Agents can call those tools without another prompt in supported project roles.

New tools start off. Updating MCP code, launch settings, roles or any other extension files resets individual tool selections. **Expose tools to agents** keeps its setting while MCP is present. After discovery, turn on the tools you still want to allow.

Turning off **Expose tools to agents** keeps your selections. You can still run declared sidebar actions by clicking them.

## Build one with an agent

In **Manage → Installed**, open **Authoring kit** beside **Install from folder**. Choose **Export Declarative starter…** for links, copy actions and status rows, or **Export MCP (Node) starter…** for a local tool example. Choose an empty folder.

Open that folder in your coding agent. Choose **Copy agent prompt** in Catalex, paste it into the agent and describe what you want. The folder includes the instructions, schema and example. You can also use **Copy AGENTS.md path** to point an agent to the bundled guide.

Ask the agent to run the offline check in the prompt and show you the results. Review and install the folder yourself. The Node example can be tested separately over standard input and output.
