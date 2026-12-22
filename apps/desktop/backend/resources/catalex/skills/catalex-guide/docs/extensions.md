# Extensions

Open **Settings → Extensions → Manage** to turn extensions on or off. Enabled extensions appear below **Manage** with their own settings. Turning one off hides its settings and sidebar panel. Your preferences stay saved.

## Built-in extensions

Turn on **Zotero** to [connect your library](references.md) and choose a scope in each Author project. Turn on **Spell Check** to configure the dictionary and spelling options.

Under **Sidebar Order**, use the arrows to move enabled extension panels within the Author or Reviewer sidebar. The lists depend on which roles each extension supports. Core sections such as Files and Outline stay in place.

## Install a custom extension

1. Choose **Install from folder** under **Custom Extensions**. Select the folder containing `extension.json`. Catalex checks the files without running them.
2. Review the roles, capabilities and files. A local MCP server can run as your user account and access files and the network. Check the command, arguments, environment and server code before trusting it.
3. Choose **Install**, or **Install & Trust** for an extension with a local server. Open the extension's settings to enter preferences and secrets.

Catalex keeps an installed copy. Edit the original folder, then choose **Update** in Manage and review the changes before confirming. Changes made directly to the installed copy invalidate trust. Reinstall from a trusted folder to restore it. Removing an extension deletes its settings and saved secrets.

## Agent Tools (MCP)

Opening a trusted extension’s settings starts its local server to discover tools if the list is empty. Use **Refresh tools** to check again. Under **Agent Tools (MCP)**, turn on **Expose tools to agents**, then turn on each tool you want agents to use. Agents can call those tools without another prompt in supported project roles.

New tools start off, including after updates. Turning off **Expose tools to agents** keeps your selections. You can still run declared sidebar actions by clicking them.

## Build one with an agent

In **Manage → Authoring Kit**, choose **Declarative** for links, copy actions and status rows, or **MCP (Node)** for a local tool example. Select **Export starter** and choose an empty folder.

Open that folder in your coding agent. Choose **Copy prompt** in Catalex, paste it into the agent and describe what you want. The folder includes the instructions, schema and example. You can also use **Copy AGENTS.md path** to point an agent to the bundled guide.

Ask the agent to run the offline check in the prompt and show you the results. Review and install the folder yourself. The Node example can be tested separately over standard input and output.
