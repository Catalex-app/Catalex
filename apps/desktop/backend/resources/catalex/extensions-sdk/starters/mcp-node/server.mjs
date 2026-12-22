import { createInterface } from "node:readline";

const notes = [
  {
    title: "Attention Is All You Need",
    subtitle: "Compare self-attention with recurrence.",
    badge: "2017",
    copyText: "Vaswani et al. (2017), Attention Is All You Need",
    url: "https://arxiv.org/abs/1706.03762",
  },
  {
    title: "Deep Residual Learning for Image Recognition",
    subtitle: "Check how skip connections affect training.",
    badge: "2015",
    copyText: "He et al., Deep Residual Learning for Image Recognition",
    url: "https://arxiv.org/abs/1512.03385",
  },
];

const tool = {
  name: "list_notes",
  description: "Find sample paper notes by title or topic.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    additionalProperties: false,
  },
};

function error(code, message) {
  return { error: { code, message } };
}

function handle({ method, params }) {
  switch (method) {
    case "initialize":
      return {
        result: {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "paper-notes-mcp", version: "1.0.0" },
        },
      };
    case "tools/list":
      return { result: { tools: [tool] } };
    case "tools/call": {
      const args = params?.arguments ?? {};
      if (
        params?.name !== tool.name ||
        typeof args !== "object" ||
        Array.isArray(args) ||
        Object.keys(args).some((key) => key !== "query") ||
        (args.query !== undefined && typeof args.query !== "string")
      )
        return error(
          -32602,
          "Expected list_notes with an optional string query.",
        );
      const query = (args.query ?? "").trim().toLowerCase();
      const items = notes.filter(({ title, subtitle }) =>
        [title, subtitle].some((field) => field.toLowerCase().includes(query)),
      );
      const count = ` · ${items.length} found`;
      const collection = Array.from(
        process.env.NOTES_COLLECTION || "Reading list",
      )
        .slice(0, 120 - count.length)
        .join("");
      const status = collection + count;
      const structuredContent = { status, items };
      return {
        result: {
          structuredContent,
          content: [{ type: "text", text: JSON.stringify(structuredContent) }],
        },
      };
    }
    default:
      return error(-32601, "Method not found");
  }
}

for await (const line of createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
})) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    console.log(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        ...error(-32700, "Parse error"),
      }),
    );
    continue;
  }
  if (request?.jsonrpc !== "2.0" || typeof request.method !== "string") {
    console.log(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        ...error(-32600, "Invalid request"),
      }),
    );
    continue;
  }
  // Notifications, including notifications/initialized, have no response.
  if (request.id === undefined) continue;
  console.log(
    JSON.stringify({ jsonrpc: "2.0", id: request.id, ...handle(request) }),
  );
}
