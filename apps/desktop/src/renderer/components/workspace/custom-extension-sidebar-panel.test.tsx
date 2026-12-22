import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { invoke } from "@/lib/desktop/core";
import { open as openExternal } from "@/lib/desktop/shell";
import {
  type InstalledExtensionSummary,
  type SidebarItem,
  isSafeHttpsUrl,
  parseSidebarActionResult,
} from "@/lib/extensions/custom-types";
import { customSidebarContent } from "@/lib/extensions/sidebar-sections";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { CustomExtensionSidebarPanel } from "./custom-extension-sidebar-panel";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const writeText = vi.fn();
const settings = vi.fn();
const tool: SidebarItem = {
  type: "action",
  label: "Search",
  action: { type: "mcp_tool", tool: "find", arguments: { limit: 10 } },
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
function render(
  items: SidebarItem[],
  overrides: Partial<InstalledExtensionSummary> = {},
) {
  const extension: InstalledExtensionSummary = {
    id: "notes",
    enabled: true,
    status: "installed",
    trusted: true,
    installedAt: "",
    sourcePathHint: "",
    error: null,
    installRevision: "first",
    configRevision: 0,
    installedDigest: "ok",
    trustedDigest: "ok",
    trustedMcpSignature: "ok",
    discoveredTools: [],
    enabledTools: [],
    mcpEnabled: false,
    manifest: {
      schemaVersion: 1,
      id: "notes",
      name: "Notes",
      version: "1",
      description: "Notes",
      roles: ["author"],
      settings: [],
      sidebar: { defaultHeight: 140, items },
    },
    ...overrides,
  };
  act(() =>
    root.render(
      <CustomExtensionSidebarPanel
        extension={extension}
        onOpenSettings={settings}
      />,
    ),
  );
  return extension;
}
function button(label: string) {
  const target = Array.from(container.querySelectorAll("button")).find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  );
  if (!target) throw new Error(`Missing button ${label}`);
  return target;
}
async function click(label: string) {
  await act(async () => button(label).click());
}

it("renders trusted status as text and dispatches only native actions", async () => {
  render([tool], { trusted: false });
  expect(container.childElementCount).toBe(0);
  render([tool], { enabled: false });
  expect(container.childElementCount).toBe(0);
  render([
    { type: "status", label: "State", value: "<b>Online</b>" },
    { type: "action", label: "Configure", action: { type: "open_settings" } },
    {
      type: "action",
      label: "Citation",
      action: { type: "copy_text", text: "Paper" },
    },
    {
      type: "action",
      label: "Visit",
      action: { type: "open_url", url: "https://example.org/paper" },
    },
    {
      type: "action",
      label: "Unsafe",
      action: { type: "open_url", url: "file:///tmp" },
    },
  ]);
  expect(container.querySelector("[data-sidebar-row]")?.textContent).toBe(
    "State<b>Online</b>",
  );
  expect(container.querySelector("b")).toBeNull();
  await click("Configure");
  expect(settings).toHaveBeenCalledOnce();
  await click("Citation");
  expect(writeText).toHaveBeenCalledWith("Paper");
  expect(toast.success).toHaveBeenCalledWith("Copied");
  writeText.mockRejectedValueOnce(new Error("denied"));
  await click("Citation");
  expect(toast.error).toHaveBeenCalledWith("Could not copy to the clipboard.");
  await click("Unsafe");
  expect(openExternal).not.toHaveBeenCalled();
  await click("Visit");
  expect(openExternal).toHaveBeenCalledWith("https://example.org/paper");
});

it("rejects non-HTTPS schemes, missing hosts, whitespace and controls", () => {
  for (const url of [
    "http://example.org",
    "javascript:alert(1)",
    "data:text/html,x",
    "https:///foo",
    "https://",
    "https://?q=1",
    "https://example.org/ a",
    "https://example.org/\n",
    "https://a\\b",
    "https://a:bad",
    "https://a/\u007f",
  ])
    expect(isSafeHttpsUrl(url), url).toBe(false);
});

it("keeps results across refreshes and clears them on configuration changes", async () => {
  const extension = render([tool]);
  const [slot] = customSidebarContent([extension], "author");
  const update = (configRevision: number) =>
    act(() => {
      useCustomExtensionsStore.setState({
        extensions: [{ ...extension, configRevision }],
      });
    });
  update(0);
  act(() =>
    root.render(<slot.Content section={slot.key} onOpenSettings={settings} />),
  );
  vi.mocked(invoke).mockResolvedValueOnce({ status: "Found" });
  await click("Search");
  update(0);
  expect(container.textContent).toContain("Found");
  update(1);
  expect(container.textContent).not.toContain("Found");
  act(() => useCustomExtensionsStore.setState({ extensions: [] }));
});

it("runs only on click, bounds result rows, and offers safe copy, open and clear", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render([tool]);
  expect(invoke).not.toHaveBeenCalled();
  await click("Search");
  expect(button("Search").disabled).toBe(true);
  expect(invoke).toHaveBeenCalledWith("extensions_invoke_sidebar_action", {
    id: "notes",
    actionIndex: 0,
    expectedRevision: "first",
  });
  const copyText = " abc ".repeat(1000);
  const items = [
    {
      title: "Paper",
      subtitle: "By Ada",
      badge: "New",
      copyText,
      url: "https://example.org/",
    },
    ...Array.from({ length: 59 }, () => ({
      title: "Other",
      url: "javascript:alert(1)",
    })),
  ];
  await act(async () => finish({ status: "Found", items }));
  expect(container.textContent).toContain("Found");
  expect(container.textContent).toContain("PaperNewBy Ada");
  expect(container.querySelectorAll('[title="Other"]')).toHaveLength(49);
  expect(container.textContent).toContain("Showing 50 of 60 items");
  expect(container.querySelectorAll('[aria-label="Open"]')).toHaveLength(1);
  await click("Copy");
  expect(writeText).toHaveBeenCalledWith(copyText);
  await click("Open");
  expect(openExternal).toHaveBeenCalledWith("https://example.org/");
  await click("Clear");
  expect(container.textContent).toBe("Search");
});

it("bounds text and malformed fields and recovers from tool errors", async () => {
  const long = "x".repeat(5000);
  const result = parseSidebarActionResult({
    status: long,
    items: [
      null,
      { title: 123 },
      { title: long, subtitle: long, badge: long, copyText: long },
    ],
  });
  expect(result.status).toHaveLength(120);
  expect(result.items).toHaveLength(1);
  const item = result.items?.[0];
  expect(item?.title).toHaveLength(120);
  expect(item?.subtitle).toHaveLength(200);
  expect(item?.badge).toHaveLength(32);
  expect(item?.copyText).toBe(long);
  expect(result.totalItems).toBeUndefined();
  const mixed = parseSidebarActionResult({
    items: [null, { title: " " }, ...Array(51).fill({ title: "Valid" })],
  });
  expect(mixed.items).toHaveLength(50);
  expect(mixed.totalItems).toBe(51);
  const summary = "📚".repeat(1000);
  expect(parseSidebarActionResult({ text: summary }).text).toBe(summary);
  vi.mocked(invoke)
    .mockRejectedValueOnce("MCP runtime is not enabled yet.")
    .mockResolvedValueOnce({ text: `${summary}x` });
  render([tool]);
  await click("Search");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "MCP runtime is not enabled yet.",
  );
  await click("Search");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector("p")?.textContent).toBe(`${summary}…`);
});

it("omits result URLs over 2,048 characters", () => {
  const url = "https://example.com/".padEnd(2048, "a");
  const result = parseSidebarActionResult({
    items: [
      { title: "short", url },
      { title: "long", url: url + "b" },
    ],
  });
  expect(result.items?.map((i) => i.url)).toEqual([url, undefined]);
});

it("rejects whitespace-only summaries even above 1,000 spaces", () => {
  expect(() => parseSidebarActionResult({ text: " ".repeat(1001) })).toThrow(
    "The tool returned no displayable result.",
  );
});
