# Paper Notes

Run `node server.mjs` with Node.js 18 or later. Paste the JSON lines from the guide into stdin. The `list_notes` tool filters two local examples by an optional `query`. Set `NOTES_COLLECTION` to change the heading. The sample needs no network or credentials. To use the secret in your own integration, add `"NOTES_TOKEN": "${secret:token}"` to `mcp.env` and set it in Catalex.

Validate and install the folder as described in AGENTS.md. Running tools inside Catalex requires a build with the MCP runtime and `node` available to the app.
