# Build a Catalex extension

Work in the exported draft folder. It contains the schema and a working example. Ask the user what they need and where it should appear. Prefer a declarative panel for static information, links and clipboard actions. Add a local stdio MCP server only for computation or external data. Explain any commands, dependencies, file access and network use before asking the user to trust code.

Under **Settings → Extensions → Manage → Installed**, open **Authoring kit** beside **Install from folder** to export a Declarative or MCP (Node) starter, copy the agent prompt or copy the AGENTS.md path. In **Sidebar Order**, select **Author** or **Reviewer** and drag enabled panels or use ↑ and ↓ on a focused row. Locked Core sections stay above extensions, which appear below **Comments**.

Catalex owns the window, layout, sidebar order, settings controls, trust checks and agent permissions. A Tier 2 extension supplies data. It cannot inject HTML, JavaScript, CSS, IPC calls or custom URL handlers. A trusted MCP process runs with the user's privileges and can access files and the network. Keep credentials out of source, arguments, logs and results.

## Manifest v1

Edit `extension.json` at the folder root. Use `"$schema": "./extension.schema.json"` for editor hints. Omit unused fields. Unknown fields and explicit nulls for optional fields are invalid. Trim labels, names and descriptions. Length limits below count characters.

- Require `schemaVersion` 1, `id` (2–48 characters, starts with a lowercase ASCII letter, then lowercase letters, digits or single internal hyphens), `name` (1–64), `version` (1–32 printable ASCII characters without spaces) and `description` (1–240). Keep the ID stable for updates. Reserved IDs are zotero, spelling, manage, core, catalex, extensions, author and reviewer.
- Optional `icon` values are puzzle, book-open, globe, search, terminal, sparkles, database, file-text, wrench, flask-conical, link, bookmark, shield, cpu, layers and folder.
- Optional `roles` accepts one to three unique values from `welcome`, `author` and `reviewer`. The default is `["author"]`. Only `author` and `reviewer` projects support sidebar panels and MCP tools. The `welcome` role prepares for future Welcome screen features and grants no project access.
- Optional `settings` is an array of up to 24 fields. Each needs a unique `id` matching `^[A-Za-z][A-Za-z0-9_-]{0,47}$`, a `label` (1–80) and a `type`. Add a short `description` if needed. Use `boolean`, `string`, `number` (optional inclusive `min` and `max`), `select` (required `options` of 1–50 distinct nonblank strings) or `secret`. A nonsecret `default` must match the type, limits and options. Booleans default to `false` when omitted. Users enter secrets in Settings. Each string or secret may use up to 8 KiB. Each saved settings or secrets file is limited to 64 KiB.
- Optional `sidebar` accepts `title` (1–64, defaults to name), `defaultHeight` (80–360 pixels, default 140) and required `items` (up to 16). Each item has a `label` (1–80). A `"type": "status"` row needs a static `value` (1–160). A `"type": "action"` row needs an `action` object as shown below.

| Action object | Effect |
| --- | --- |
| `{"type":"open_settings"}` | Open this extension's settings |
| `{"type":"copy_text","text":"example"}` | Copy 1–4096 nonblank characters |
| `{"type":"open_url","url":"https://example.org/"}` | Open HTTPS links with a host and no spaces, controls or backslashes |
| `{"type":"mcp_tool","tool":"list_notes","arguments":{}}` | Call on click only. Requires `mcp`. Tool names match `^[A-Za-z0-9_-]{1,64}$`. Arguments default to an empty object. |

## Optional mcp block

- `command` is an executable name such as `node` or a relative executable path inside the extension. Avoid shell wrappers. No absolute paths, backslashes, colons or parent traversal.
- `args` is an optional array of at most 32 strings. Use `["${extensionDir}/server.mjs"]` for a bundled script. Do not use NUL in arguments or environment values. Expanded arguments may use 16 KiB in total. Expanded environment values may use 16 KiB each, with 64 KiB for the environment.
- `env` maps environment names to strings. Use `${setting:collection}` for a declared nonsecret field and `${secret:token}` for a declared secret. These substitutions belong in environment values only. Keys match `^[A-Za-z_][A-Za-z0-9_]*$`. Catalex reserves PATH, HOME, TMPDIR, USER, SHELL, NODE_OPTIONS, PYTHONSTARTUP, PYTHONPATH and prefixes LD_, DYLD_, CATALEX_ regardless of case.
- Optional `promptRule` gives agents brief tool guidance (up to 600 characters). Optional `timeoutSeconds` is an integer from 5 to 120, default 30.

### Test the server separately

Use newline-delimited JSON-RPC 2.0 on stdin and stdout. Catalex requests MCP protocol `2025-06-18` and accepts negotiated versions in `YYYY-MM-DD` format. Send logs to stderr. For the Node starter, run `node server.mjs` in the draft folder and send these lines in order.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_notes","arguments":{"query":"attention"}}}
```

Reply once per request with the same ID. Return the protocol version, server info and tools capability, ignore the notification, list tools with names, descriptions and JSON input schemas, then validate arguments before calling a tool. Keep messages below 1 MiB and expose at most 128 tools with descriptions up to 600 characters.

For sidebar calls put this object in `result.structuredContent` and include its JSON as a text entry in `result.content` for text clients.

```json
{"status":"1 found","items":[{"title":"Paper","subtitle":"Reading note","badge":"New","copyText":"Citation","url":"https://example.org/"}]}
```

All top-level fields are optional. The panel shows the first 1,000 characters of `text` followed by an ellipsis if shortened. Keep `status` within 120 characters. The panel shows the first 50 valid items and reports the total if more are available. Only `title` (1–120) is required per item. Limit `subtitle` to 200 and `badge` to 32. The Copy button copies nonempty `copyText` in full. Only HTTPS links up to 2,048 characters are shown. If no nonblank status, text or valid item remains, the panel reports “The tool returned no displayable result.” A declared sidebar action runs on click independently of agent permissions.

Under **Settings → Extensions → your extension → Agent Tools (MCP)**, the user can **Refresh tools**, turn on **Expose tools to agents** and select individual tools. Newly discovered tools start off, including after updates. Enabled tools are preapproved for supported roles as `ext_<id_with_underscores>__<tool>`. New grants apply on the next turn. Keep tool names stable. Return at most 128 tools with brief descriptions and object input schemas up to 16 KiB each.

## Validate and hand off

1. Keep the draft outside Catalex storage. Include only regular files and folders with UTF-8 paths. No symlinks, hard links, special files or traversal. Limit the draft to 200 files, 1024 directory entries, 2 MiB per file and 10 MiB total. Catalex skips `.git`, `.DS_Store` and `Thumbs.db`.
2. Use the executable path from **Settings → Extensions → Manage → Installed → Authoring kit → Copy agent prompt**. Run `catalex-desktop --check-extension <dir> --json` with that executable and the quoted draft directory, or run the copied command inside the draft. Validation works offline and executes no extension code. Check for exit 0 and `"valid": true`. Read diagnostics on stderr on failure, fix the draft and repeat.
3. Summarize changes and dependencies. Have the user choose **Install from folder** in Manage, review files, roles and the MCP command, arguments and environment, then select **Install** or **Install & Trust**. For updates edit the draft, validate again and choose **Update** beside the existing extension. Review the diff and renew trust. Never edit the installed snapshot.
