import { DEFAULT_PROMPT_LIBRARY } from "../../../prompt-library";
import { invoke } from "@/lib/desktop/core";
import { getCurrentWebview } from "@/lib/desktop/webview";
import { open as openFolder } from "@/lib/desktop/dialog";
import { browserHarness } from "@/lib/desktop/bridge";
import { ensureDesktopBrowserMocks } from "@/dev/desktop-browser-mocks";
import { useCustomExtensionsStore } from "@/stores/custom-extensions-store";
import { isMacPlatform } from "@/lib/keyboard-shortcuts";
import { listen } from "@/lib/desktop/event";
import { toast } from "sonner";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorFontSizeDropdown, SettingsWindow } from "./settings-window";
import { DEFAULT_MODE_THEMES } from "@/lib/ui-theme";
import { useSettingsStore } from "@/stores/settings-store";
import { useZoteroStore } from "@/stores/zotero-store";
import { open as openExternal } from "@/lib/desktop/shell";
import type { ZoteroStatus } from "@/lib/zotero-api";

vi.mock("@/lib/app-version", () => ({
  resolveAppVersion: vi.fn(async () => "0.0.0-test"),
}));

vi.mock("@/lib/markdown-theme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/markdown-theme")>()),
  resolveMarkdownThemeDirectory: vi.fn(async () => "/themes"),
  listMarkdownThemes: vi.fn(async () => []),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function pressEnter(element: Element) {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
}

describe("EditorFontSizeDropdown", () => {
  let container: HTMLDivElement;
  let root: Root;
  let value = 14;
  let onValueChange: ReturnType<typeof vi.fn>;
  const originalScrollIntoView = Element.prototype.scrollIntoView;

  function renderDropdown() {
    act(() => {
      root.render(
        <EditorFontSizeDropdown value={value} onValueChange={onValueChange} />,
      );
    });
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    value = 14;
    Element.prototype.scrollIntoView = vi.fn();
    onValueChange = vi.fn((nextValue: number) => {
      value = nextValue;
      renderDropdown();
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    Element.prototype.scrollIntoView = originalScrollIntoView;
    document.body.replaceChildren();
  });

  it("opens a compact option list without a search input", async () => {
    renderDropdown();

    const trigger = container.querySelector(
      '[role="combobox"][aria-label="Editor font size"]',
    )!;
    expect(trigger.classList).toContain("font-mono");
    await pressEnter(trigger);

    const options = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    );
    expect(document.body.querySelector("input")).toBeNull();
    expect(options).toHaveLength(15);
    expect(options[0]?.textContent).toBe("8px");
    expect(options[options.length - 1]?.textContent).toBe("22px");
    expect(options[6]?.querySelector(".font-mono")?.textContent).toBe("14px");
    expect(options[6]?.getAttribute("data-state")).toBe("checked");
  });

  it("selects the maximum font size from the dropdown", async () => {
    renderDropdown();

    const trigger = container.querySelector(
      '[role="combobox"][aria-label="Editor font size"]',
    )!;
    expect(trigger.classList).toContain("font-mono");
    await pressEnter(trigger);

    const maxOption = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    ).find((button) => button.textContent === "22px");
    expect(maxOption).toBeTruthy();
    await pressEnter(maxOption!);

    expect(onValueChange).toHaveBeenLastCalledWith(22);
    expect(container.textContent).toContain("22px");
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  });
});

describe("SettingsWindow", () => {
  let container: HTMLDivElement;
  let root: Root;

  const connectedStatus: ZoteroStatus = {
    extensionEnabled: true,
    connected: true,
    activeTransport: "local",
    localAvailable: true,
    localStatus: "available",
    bbtAvailable: true,
    webConfigured: true,
    webUsername: "alice",
    webUserId: "42",
    localEnabled: true,
    bbtEnabled: true,
    webEnabled: true,
    localPort: 23119,
    localEndpoint: "http://127.0.0.1:23119/api",
    bbtEndpoint: "http://127.0.0.1:23119/better-bibtex/json-rpc",
    webEndpoint: "https://api.zotero.org",
    mcpEnabled: true,
    availableTools: [
      {
        name: "zotero_browse",
        description: "Scope, collections, tags, optional targetBibPath.",
      },
      {
        name: "zotero_search",
        description: "Search project scope or all Zotero.",
      },
      {
        name: "zotero_get_item",
        description:
          "Get 1-10 items with BibTeX, abstracts, notes and highlights.",
      },
    ],
    enabledTools: ["zotero_browse", "zotero_search", "zotero_get_item"],
  };

  const disabled = {
    ...connectedStatus,
    extensionEnabled: false,
    connected: false,
  };
  const refreshOnMount = vi.fn(async () => {
    useZoteroStore.setState({ status: disabled });
    return disabled;
  });
  let originalZotero: ReturnType<typeof useZoteroStore.getState>;

  beforeEach(async () => {
    originalZotero = useZoteroStore.getState();
    refreshOnMount.mockClear();
    useZoteroStore.setState({ status: null, refreshStatus: refreshOnMount });
    useSettingsStore.setState({ modeThemes: { ...DEFAULT_MODE_THEMES } });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    Element.prototype.scrollIntoView = vi.fn();
    await act(async () => {
      root.render(<SettingsWindow />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    useZoteroStore.setState(originalZotero);
    useSettingsStore.setState({ keyboardShortcutOverrides: {} });
    window.history.replaceState(null, "", "/");
    document.body.replaceChildren();
  });

  it("saves an editor color without a second cross-window broadcast", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        postMessage = postMessage;
        close() {}
      },
    );
    const previous = useSettingsStore.getState().editorColorScheme;
    try {
      await act(async () =>
        container
          .querySelector<HTMLInputElement>(
            '[aria-label="Editor color scheme"] input[value="ocean"]',
          )!
          .click(),
      );
      expect(
        JSON.parse(localStorage.getItem("catalex-settings")!).state
          .editorColorScheme,
      ).toBe("ocean");
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      act(() => useSettingsStore.getState().setEditorColorScheme(previous));
      vi.unstubAllGlobals();
    }
  });

  it("shows independent theme assignments alongside light and dark appearance", () => {
    expect(
      container.querySelector<HTMLInputElement>(
        '[role="radiogroup"][aria-label="Appearance"] input:checked',
      )?.value,
    ).toBe("system");
    expect(
      container.querySelector('[aria-label="Artisan theme"]')?.textContent,
    ).toBe("Classic");
    expect(
      container.querySelector('[aria-label="Duet theme"]')?.textContent,
    ).toBe("Modern");
    expect(container.querySelector('[aria-label="Vibe theme"]')).toBeNull();
  });

  it("keeps picker search targets in order with zoom actions inside the input", async () => {
    const rows = container.querySelectorAll<HTMLElement>(
      '[data-settings-row-id^="appearance-"]',
    );
    expect(Array.from(rows, (row) => row.dataset.settingsRowId)).toEqual([
      "appearance-theme",
      "appearance-solarize",
      "appearance-app-zoom",
      "appearance-editor-minimap",
      "appearance-editor-color-scheme",
      "appearance-editor-font-size",
      "appearance-mode-theme-artisan",
      "appearance-mode-theme-duet",
      "appearance-show-tooltips",
      "appearance-tooltip-delay",
    ]);
    expect(
      rows[4].querySelector(
        '[role="radiogroup"][aria-label="Editor color scheme"]',
      ),
    ).toBeTruthy();
    const zoom = rows[2].querySelector("[data-settings-input]")!;
    const level = zoom.querySelector<HTMLInputElement>(
      '[aria-label="App zoom level"]',
    )!;
    const zoomIn = zoom.querySelector<HTMLButtonElement>(
      '[aria-label="Zoom in app"]',
    )!;
    const zoomOut = zoom.querySelector<HTMLButtonElement>(
      '[aria-label="Zoom out app"]',
    )!;
    const reset = rows[2].querySelector<HTMLButtonElement>(
      '[aria-label="Reset app zoom"]',
    )!;
    expect(level.classList).toContain("font-mono");
    expect(level.classList).toContain("field-sizing-content");
    expect(level.nextElementSibling?.textContent).toBe("%");
    await act(async () => {
      level.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(level, "137%");
      level.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(level.nextElementSibling?.textContent).toBe("");
    await act(async () => level.blur());
    expect(level.value).toBe("137");
    await act(async () => reset.click());
    expect(reset.disabled).toBe(true);
    await act(async () => zoomIn.click());
    expect(level.value).toBe("110");
    await act(async () => zoomOut.click());
    expect(level.value).toBe("100");
    vi.mocked(getCurrentWebview().setZoom).mockRejectedValueOnce(
      new Error("closed"),
    );
    await act(async () => zoomOut.click());
    expect(rows[2].querySelector('[role="alert"]')?.textContent).toContain(
      "Could not change app zoom",
    );
    expect(level.value).toBe("100");
    await act(async () => zoomIn.click());
    expect(rows[2].querySelector('[role="alert"]')).toBeNull();
    await act(async () => reset.click());
    expect(level.value).toBe("100");
  });

  it("clears the Settings search and restores navigation", () => {
    const input = container.querySelector<HTMLInputElement>(
      '[data-settings-input] > input[type="search"][aria-label="Search settings"]',
    )!;
    const clear = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Clear search"]',
      );
    const navigation = container.querySelector("nav")!;
    const initial = navigation.textContent;
    expect(clear()).toBeNull();
    search("classic");
    expect(navigation.textContent).not.toBe(initial);
    act(() => {
      clear()!.focus();
      clear()!.click();
    });
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
    expect(clear()).toBeNull();
    expect(navigation.textContent).toBe(initial);
  });

  it("finds theme assignments by an available theme name", () => {
    const input = container.querySelector(
      'input[placeholder="Search settings"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "classic");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const navigation = container.querySelector("nav");
    expect(navigation?.textContent).toContain("Artisan theme");
    expect(navigation?.textContent).toContain("Duet theme");
    expect(navigation?.textContent).not.toContain("Vibe theme");
    expect(navigation?.textContent).toContain("Classic");
  });

  function search(query: string) {
    const input = container.querySelector(
      'input[placeholder="Search settings"]',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, query);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function clickButton(label: string) {
    const button = Array.from(container.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === label,
    );
    expect(button).toBeDefined();
    act(() => button!.click());
  }

  it("keeps the storage breakdown mounted while inventory loads and links focus in both directions", async () => {
    const host = vi.mocked(invoke);
    let finish!: (inventory: unknown) => void;
    const inventory = new Promise((resolve) => {
      finish = resolve;
    });
    host.mockImplementation(async (command) =>
      command === "desktop:storage:list" ? inventory : undefined,
    );
    try {
      clickButton("Storage");
      const section = container.querySelector(
        '[aria-label="Storage settings"]',
      )!;
      const rows = () =>
        Array.from(
          section.querySelectorAll<HTMLElement>("[data-active][role=group]"),
        );
      const loadingRows = rows();
      expect(loadingRows.map((row) => row.getAttribute("aria-label"))).toEqual([
        "Stored projects",
        "Shared app data",
        "Settings and local data",
        "Browser cache",
      ]);
      expect(section.textContent).toContain("Calculating…");
      expect(
        section.querySelector('[aria-label="Clear browser cache"]'),
      ).toBeNull();
      await act(async () =>
        finish({
          projects: [],
          sharedBytes: 20,
          profileBytes: 30,
          browserCacheBytes: 50,
          totalBytes: 100,
        }),
      );
      expect(section.textContent).toContain("100 B");
      rows().forEach((row, index) => expect(row).toBe(loadingRows[index]));
      const cache = section.querySelector<HTMLButtonElement>(
        '[aria-label="Browser cache: 50 B"]',
      )!;
      act(() => cache.focus());
      expect(loadingRows[3].dataset.active).toBe("true");
      act(() => loadingRows[1].focus());
      expect(cache.classList).toContain("opacity-30");
      expect(loadingRows[3].dataset.active).toBe("false");
      act(() => loadingRows[1].blur());
      expect(cache.classList).not.toContain("opacity-30");
    } finally {
      host.mockReset();
    }
  });

  it("stops pulsing the same storage placeholders on failure and retries on refresh", async () => {
    const host = vi.mocked(invoke);
    let attempts = 0;
    host.mockImplementation(async (command) => {
      if (command !== "desktop:storage:list") return;
      if (++attempts === 1) throw new Error("No inventory");
      return { projects: [], totalBytes: 42 };
    });
    try {
      clickButton("Storage");
      const storage = container.querySelector(
        '[aria-label="Storage settings"]',
      )!;
      const placeholders = Array.from(
        storage.querySelectorAll(
          '[aria-label="Storage composition"] .animate-pulse, [data-active] .animate-pulse',
        ),
      );
      expect(placeholders).toHaveLength(5);
      const staticClasses = placeholders.map((element) =>
        element.className.replace("animate-pulse", "").trim(),
      );
      await act(async () => {});
      const total = storage.querySelector('[aria-label="Storage composition"]')!
        .previousElementSibling!;
      expect(total.textContent).toContain("Unavailable");
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(attempts).toBe(1);
      expect(storage.querySelector(".animate-pulse")).toBeNull();
      for (const [index, element] of placeholders.entries()) {
        expect(storage.contains(element)).toBe(true);
        expect(element.className).toBe(staticClasses[index]);
      }
      await act(async () =>
        storage
          .querySelector<HTMLButtonElement>('[aria-label="Refresh storage"]')!
          .click(),
      );
      expect(storage.textContent).toContain("42 B");
      expect(total.textContent).not.toContain("Unavailable");
    } finally {
      host.mockReset();
    }
  });

  it("updates a saved history budget without scanning storage again", async () => {
    const host = vi.mocked(invoke);
    const mb = 1024 ** 2;
    host.mockImplementation(async (command) =>
      command === "desktop:storage:list"
        ? {
            projects: [
              {
                id: "paper",
                name: "Paper",
                paths: ["/paper"],
                historyBytes: 150 * mb,
                historyLimitBytes: 250 * mb,
                totalBytes: 150 * mb,
                cacheBytes: 0,
                agentBytes: 0,
                otherBytes: 0,
              },
            ],
            totalBytes: 150 * mb,
          }
        : undefined,
    );
    try {
      await act(async () => clickButton("Storage"));
      act(() =>
        container
          .querySelector<HTMLButtonElement>(
            '[aria-label="Storage details for Paper"]',
          )!
          .click(),
      );
      const trigger = container.querySelector(
        '[aria-label="History budget for Paper"]',
      )!;
      expect(trigger.textContent).toContain("250.0 MB");
      await pressEnter(trigger);
      await pressEnter(
        Array.from(document.querySelectorAll('[role="option"]')).find(
          (item) => item.textContent === "100.0 MB",
        )!,
      );
      expect(host).toHaveBeenCalledWith("desktop:storage:limit", {
        projectId: "paper",
        bytes: 100 * mb,
      });
      expect(trigger.textContent).toContain("100.0 MB");
      expect(container.textContent).toContain("50.0 MB over budget");
      expect(container.textContent).toContain("History budget saved");
      expect(
        host.mock.calls.filter(
          ([command]) => command === "desktop:storage:list",
        ),
      ).toHaveLength(1);
    } finally {
      host.mockReset();
    }
  });

  it("merges saved budgets into an in-flight refresh without losing other projects' updates", async () => {
    const host = vi.mocked(invoke);
    const mb = 1024 ** 2;
    const project = (name: string) => ({
      id: name,
      name,
      paths: [`/${name}`],
      sourceAvailable: true,
      historyBytes: mb,
      historyLimitBytes: 250 * mb,
      totalBytes: mb,
      cacheBytes: 0,
      agentBytes: 0,
      otherBytes: 0,
    });
    const paper = project("Paper");
    const draft = project("Draft");
    let finish!: (value: unknown) => void;
    const delayed = new Promise((resolve) => {
      finish = resolve;
    });
    let requests = 0;
    host.mockImplementation(async (command) => {
      if (command !== "desktop:storage:list") return;
      if (++requests === 2) return delayed;
      return { projects: [paper, draft], totalBytes: 2 * mb };
    });
    const budget = (name: string) =>
      container.querySelector(`[aria-label="History budget for ${name}"]`);
    async function expand(name: string) {
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            `[aria-label="Storage details for ${name}"]`,
          )!
          .click(),
      );
    }
    async function save(name: string, value: string) {
      await expand(name);
      await pressEnter(budget(name)!);
      await pressEnter(
        Array.from(document.querySelectorAll('[role="option"]')).find(
          (item) => item.textContent === value,
        )!,
      );
      expect(budget(name)?.textContent).toContain(value);
    }
    try {
      await act(async () => clickButton("Storage"));
      const refresh = container.querySelector<HTMLButtonElement>(
        '[aria-label="Refresh storage"]',
      )!;
      await act(async () => refresh.click());
      await save("Paper", "500.0 MB");
      await save("Draft", "100.0 MB");
      await save("Paper", "100.0 MB");
      expect(requests).toBe(2);
      expect(refresh.disabled).toBe(true);
      await act(async () =>
        finish({
          projects: [
            paper,
            {
              ...draft,
              isOpen: true,
              totalBytes: 99 * mb,
              historyBytes: 99 * mb,
            },
          ],
          totalBytes: 100 * mb,
        }),
      );
      expect(refresh.disabled).toBe(false);
      expect(budget("Paper")?.textContent).toContain("100.0 MB");
      const row = container.querySelector(
        '[data-testid="stored-project-Draft"]',
      )!;
      expect(row.textContent).toContain("Open");
      expect(row.textContent).toContain("99.0 MB");
      await expand("Draft");
      expect(budget("Draft")?.textContent).toContain("100.0 MB");
      expect(requests).toBe(2);
      await act(async () => refresh.click());
      expect(budget("Draft")?.textContent).toContain("250.0 MB");
      expect(requests).toBe(3);
    } finally {
      host.mockReset();
    }
  });

  it("opens the requested storage project from another section without replaying the URL", async () => {
    const host = vi.mocked(invoke);
    host.mockImplementation(async (command) =>
      command === "desktop:storage:list"
        ? {
            projects: ["original", "requested"].map((id) => ({
              id,
              name: id,
              paths: [`/${id}`],
              totalBytes: 0,
              historyBytes: 0,
              historyLimitBytes: 1024,
              cacheBytes: 0,
              agentBytes: 0,
              otherBytes: 0,
            })),
            totalBytes: 0,
          }
        : undefined,
    );
    const expanded = (id: string) =>
      container
        .querySelector(`[aria-label="Storage details for ${id}"]`)
        ?.getAttribute("aria-expanded");
    try {
      window.history.replaceState(
        null,
        "",
        "/?section=storage&project=original",
      );
      await act(async () => root.render(<SettingsWindow key="storage" />));
      expect(expanded("original")).toBe("true");
      clickButton("Appearance");
      const send = (event: string, payload: string) => {
        const handler = vi
          .mocked(listen)
          .mock.calls.slice()
          .reverse()
          .find(([name]) => name === event)![1];
        handler({ event, payload, id: 1 });
      };
      await act(async () => {
        send("settings-storage-project", "requested");
        send("settings-navigate", "storage");
      });
      expect(expanded("original")).toBe("false");
      expect(expanded("requested")).toBe("true");
      expect(
        vi.mocked(Element.prototype.scrollIntoView).mock.contexts,
      ).toContain(
        container.querySelector('[data-testid="stored-project-requested"]'),
      );
      clickButton("Appearance");
      await act(async () => clickButton("Storage"));
      expect(expanded("original")).toBe("false");
      expect(expanded("requested")).toBe("false");
    } finally {
      host.mockReset();
    }
  });

  function drag(target: Element, type: string) {
    return act(async () => {
      target.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          dataTransfer: { setData: vi.fn() },
        }),
      );
    });
  }

  it("blocks overlapping prompt moves, stops at a failed swap and reloads the saved order", async () => {
    const host = vi.mocked(invoke);
    const [a, b, c, d] = DEFAULT_PROMPT_LIBRARY;
    let fail!: (error: Error) => void;
    const secondWrite = new Promise((_, reject) => {
      fail = reject;
    });
    let writes = 0;
    const grips = () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          "[data-library-prompt-id] button[draggable]",
        ),
      );
    await act(async () => clickButton("Agent"));
    const [first, second, third, fourth] = grips();
    vi.stubGlobal("catalex", { listen: () => () => {} });
    host.mockImplementation(async (command) => {
      if (command === "desktop:prompts:update") {
        if (++writes === 1)
          return { mode: "author", revision: 1, prompts: [b, a, c, d] };
        return secondWrite;
      }
      if (command === "desktop:prompts:read")
        return { mode: "author", revision: 2, prompts: [b, a, d, c] };
    });
    try {
      await drag(first, "dragstart");
      await drag(fourth, "dragover");
      await drag(fourth, "drop");
      expect(writes).toBe(2);
      expect(first.draggable).toBe(false);
      expect(first.getAttribute("aria-disabled")).toBe("true");
      act(() => {
        second.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
        );
      });
      await act(async () => fail(new Error("Save failed")));
      expect(writes).toBe(2);
      expect(grips()).toEqual([second, first, fourth, third]);
      expect(first.draggable).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      host.mockReset();
    }
  });

  it("moves prompts across several rows and keeps the same grip for keyboard moves", async () => {
    const { promptLibrary } = useSettingsStore.getState();
    try {
      await act(async () => clickButton("Agent"));
      const grips = () =>
        Array.from(
          container.querySelectorAll<HTMLButtonElement>(
            "[data-library-prompt-id] button[draggable=true]",
          ),
        );
      const [first, second, third] = grips();
      await drag(first, "dragstart");
      await drag(third, "dragover");
      expect(third.parentElement?.classList).toContain("bg-muted");
      await drag(third, "dragleave");
      expect(third.parentElement?.classList).not.toContain("bg-muted");
      await drag(third, "dragover");
      await drag(third, "drop");
      expect(grips()[0]).toBe(second);
      expect(grips()[2]).toBe(first);
      await act(async () => {
        first.focus();
        first.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
        );
      });
      expect(grips()[1]).toBe(first);
      expect(document.activeElement).toBe(first);
    } finally {
      act(() => useSettingsStore.setState({ promptLibrary }));
    }
  });

  it("exports a starter and copies the authoring instructions from Manage", async () => {
    ensureDesktopBrowserMocks();
    const harness = browserHarness()!;
    const writeText = vi.fn();
    const host = vi.mocked(invoke);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      host.mockImplementation(async (cmd, args) => harness.invoke(cmd, args));
      vi.mocked(openFolder).mockResolvedValueOnce("/starter");
      clickButton("Manage");
      expect(
        container.querySelector("nav .lucide-blocks")?.closest("button")
          ?.textContent,
      ).toBe("Manage");
      expect(container.querySelector('[aria-label^="Configure "]')).toBeNull();
      expect(container.textContent).toContain("No sidebar extensions enabled.");
      const select = async (label: string) => {
        const trigger = Array.from(container.querySelectorAll("button")).find(
          (el) => el.textContent?.trim() === "Authoring kit",
        )!;
        await act(async () => {
          trigger.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
        });
        const item = Array.from(
          document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
        ).find((el) => el.textContent === label);
        expect(item, label).toBeDefined();
        await act(async () => item!.click());
      };
      await select("Export Declarative starter…");
      expect(host).toHaveBeenCalledWith("extensions_export_starter", {
        destinationDir: "/starter",
        template: "declarative",
      });
      vi.mocked(openFolder).mockResolvedValueOnce("/node");
      await select("Export MCP (Node) starter…");
      expect(host).toHaveBeenCalledWith("extensions_export_starter", {
        destinationDir: "/node",
        template: "mcp-node",
      });
      await select("Copy agent prompt");
      expect(writeText).toHaveBeenCalledWith(
        expect.stringMatching(
          /AGENTS\.md.*extension\.schema\.json.*--check-extension/,
        ),
      );
      await select("Copy AGENTS.md path");
      expect(writeText).toHaveBeenLastCalledWith(
        "/mock/catalex/extensions-sdk/AGENTS.md",
      );
    } finally {
      host.mockReset();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("reviews a draft, retries changed files, manages fields and persists role ordering", async () => {
    ensureDesktopBrowserMocks();
    const harness = browserHarness()!;
    const host = vi.mocked(invoke);
    const folder = vi.mocked(openFolder);
    folder.mockResolvedValue("/draft");
    let changed = true;
    host.mockImplementation(async (cmd, args) => {
      if (cmd === "extensions_install" && changed) {
        changed = false;
        throw new Error("Draft changed. Preview it again before installing.");
      }
      if (cmd.startsWith("extensions_")) return harness.invoke(cmd, args);
    });
    const button = async (label: string, scope: ParentNode = document) => {
      const target = Array.from(scope.querySelectorAll("button")).find(
        (el) =>
          (el.getAttribute("aria-label") ?? el.textContent?.trim()) === label,
      );
      expect(target, label).toBeDefined();
      await act(async () => target!.click());
    };
    const input = (label: string) =>
      container.querySelector<HTMLInputElement>(
        `input[aria-label="${label}"]`,
      )!;
    const edit = async (label: string, value: string, commit = true) => {
      const element = input(label);
      act(() => {
        element.focus();
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(element, value);
        element.dispatchEvent(new Event("input", { bubbles: true }));
      });
      if (commit)
        await act(async () =>
          element.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          ),
        );
    };
    const dialog = () => document.querySelector('[role="dialog"]')!;
    const nav = () => container.querySelector("nav")!.textContent;
    const store = useCustomExtensionsStore;
    try {
      act(() => useZoteroStore.setState({ status: connectedStatus }));
      await button("Manage");
      await button("Install from folder");
      expect(folder).toHaveBeenCalledWith({
        directory: true,
        multiple: false,
        title: "Select extension folder",
      });
      expect(dialog().textContent).toContain("Reviewer access");
      expect(dialog().textContent).not.toMatch(
        /toggles will reset|Keeps saved secrets|Removes unused secrets/,
      );
      expect(dialog().textContent).toContain("your user account");
      expect(dialog().textContent).toContain(
        "Agent guidance: Use Reading List tools",
      );
      expect(dialog().textContent).toContain(`\${secret:token}`);
      expect(dialog().querySelector("details pre")?.textContent).toContain(
        "+++ b/extension.json",
      );
      await button("Install & Trust");
      expect(host).toHaveBeenCalledWith("extensions_install", {
        draftDir: "/draft",
        expectedDigest: "1.0.0",
        expectedPreviousRevision: null,
        trustMcp: true,
      });
      expect(dialog().textContent).toContain("Draft changed");
      await button("Preview again");
      await button("Install & Trust");
      expect(nav()).toContain("Reading List");
      expect(container.textContent).toContain("1.0.0 · Author · Reviewer");
      const panel = container.querySelector("#sidebar-order-panel")!;
      const core = () =>
        Array.from(
          panel.querySelectorAll("[data-sidebar-order-core]"),
          (item) => item.textContent,
        );
      const coreIcons = () =>
        Array.from(
          panel.querySelectorAll("[data-sidebar-order-core] svg"),
          (svg) =>
            Array.from(svg.classList).find(
              (name) => name.startsWith("lucide-") && name !== "lucide",
            ),
        );
      const row = (title: string) =>
        panel.querySelector<HTMLButtonElement>(`[aria-label="Move ${title}"]`)!;
      const press = async (el: Element, key: string) =>
        act(async () => {
          el.dispatchEvent(
            new KeyboardEvent("keydown", { bubbles: true, key }),
          );
        });
      const tab = (role: string) =>
        container.querySelector(`#sidebar-order-tab-${role}`)!;
      expect(panel.querySelector(".lucide-lock")).toBeNull();
      expect(core()).toEqual([
        "Files",
        "Outline",
        "System Prompts",
        "Comments",
      ]);
      expect(coreIcons()).toEqual([
        "lucide-folder",
        "lucide-list",
        "lucide-bot-message-square",
        "lucide-message-square-text",
      ]);
      await press(tab("author"), "ArrowRight");
      expect(document.activeElement).toBe(tab("reviewer"));
      expect(core()).toEqual(["Review", "Files", "Outline", "Comments"]);
      expect(coreIcons()).toEqual([
        "lucide-list-checks",
        "lucide-folder",
        "lucide-list",
        "lucide-message-square-text",
      ]);
      expect(panel.textContent).not.toContain("Zotero");
      expect(panel.textContent).toContain("Reading List");
      expect(row("Reading List")).toBeNull();
      await press(tab("reviewer"), "Home");
      await press(tab("author"), "End");
      await press(tab("reviewer"), "ArrowLeft");
      expect(document.activeElement).toBe(tab("author"));
      expect(row("Reading List").draggable).toBe(true);
      await press(row("Reading List"), "ArrowUp");
      expect(store.getState().sidebarOrder).toEqual({
        author: ["reading-list", "zotero"],
        reviewer: [],
      });
      expect(store.getState().extensions[0].discoveredTools).toEqual([]);
      act(() =>
        store.setState({
          sidebarOrder: {
            author: ["reading-list", "hidden", "zotero"],
            reviewer: [],
          },
        }),
      );
      const transfer = { setData: vi.fn() };
      const drag = async (title: string, type: string) =>
        act(async () => {
          row(title).dispatchEvent(
            Object.assign(
              new Event(type, { bubbles: true, cancelable: true }),
              { dataTransfer: transfer },
            ),
          );
        });
      await drag("Reading List", "dragstart");
      await drag("Zotero", "dragover");
      await drag("Zotero", "drop");
      expect(store.getState().sidebarOrder.author).toEqual([
        "zotero",
        "hidden",
        "reading-list",
      ]);
      await press(row("Reading List"), "ArrowUp");
      expect(store.getState().sidebarOrder.author).toEqual([
        "reading-list",
        "hidden",
        "zotero",
      ]);
      await press(row("Reading List"), "ArrowDown");
      expect(store.getState().sidebarOrder.author).toEqual([
        "zotero",
        "hidden",
        "reading-list",
      ]);
      await button("Enable Reading List");
      expect(nav()).not.toContain("Reading List");
      search("Paper limit");
      clickButton("Paper limit");
      await act(async () => {
        await new Promise(requestAnimationFrame);
      });
      expect(
        vi.mocked(Element.prototype.scrollIntoView).mock.contexts,
      ).toContain(
        container.querySelector(
          '[data-settings-row-id="manage-ext-reading-list"]',
        ),
      );
      search("");
      await button("Enable Reading List");
      await button("Reading List");
      expect(host).toHaveBeenCalledWith("extensions_refresh_mcp_tools", {
        id: "reading-list",
      });
      expect(container.textContent).toContain("Use Reading List tools");
      const expectedRevision = store.getState().extensions[0].installRevision;
      const toolSwitch = () =>
        container.querySelector<HTMLButtonElement>(
          '[role="switch"][aria-label="list_papers"]',
        )!;
      expect(toolSwitch().disabled).toBe(true);
      await button("Refresh tools");
      expect(host).toHaveBeenCalledWith("extensions_refresh_mcp_tools", {
        id: "reading-list",
      });
      expect(container.querySelector("details pre")?.textContent).toContain(
        "3 tools available",
      );
      await button("Expose tools to agents");
      expect(toolSwitch().disabled).toBe(false);
      expect(toolSwitch().getAttribute("aria-checked")).toBe("false");
      await button("list_papers");
      expect(host).toHaveBeenCalledWith("extensions_set_tool_enabled", {
        expectedRevision,
        id: "reading-list",
        tool: "list_papers",
        enabled: true,
      });
      await button("Expose tools to agents");
      expect(host).toHaveBeenCalledWith("extensions_set_mcp_enabled", {
        expectedRevision,
        id: "reading-list",
        enabled: false,
      });
      expect(toolSwitch().disabled).toBe(true);
      expect(toolSwitch().getAttribute("aria-checked")).toBe("true");
      await button("Sync reading list");
      await edit("Collection", "New papers");
      await edit("Paper limit", "110");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "100",
      );
      await edit("Paper limit", "42");
      expect(
        container.querySelector('[aria-label="Sort by"]')?.textContent,
      ).toContain("Date");
      const select = container.querySelector<HTMLElement>(
        '[aria-label="Sort by"]',
      )!;
      await pressEnter(select);
      const option = Array.from(
        document.querySelectorAll('[role="option"]'),
      ).find((node) => node.textContent === "Title")!;
      await pressEnter(option);
      expect(select.textContent).toContain("Title");
      const secret = input("API key");
      const actions = () => secret.parentElement!.querySelectorAll("button");
      expect(secret.placeholder).toBe("Enter key");
      expect(actions()).toHaveLength(0);
      await edit("API key", "private", false);
      expect(actions()).toHaveLength(1);
      expect(actions()[0].textContent).toBe("Save");
      expect(input("API key").type).toBe("password");
      await button("Save");
      expect(input("API key").value).toBe("");
      expect(container.textContent).toContain("Saved");
      expect(await store.getState().getSettings("reading-list")).toEqual({
        values: {
          sync: false,
          collection: "New papers",
          limit: 42,
          sort: "Title",
        },
        secretKeysSet: ["token"],
      });
      expect(secret.placeholder).toBe("••••••••");
      expect(actions()).toHaveLength(1);
      expect(actions()[0].getAttribute("aria-label")).toBe("Clear secret");
      await edit("API key", "replacement", false);
      expect(actions()).toHaveLength(1);
      expect(actions()[0].textContent).toBe("Save");
      await press(secret, "Escape");
      expect(secret.value).toBe("");
      expect(actions()[0].getAttribute("aria-label")).toBe("Clear secret");
      await edit("API key", "replacement");
      expect(secret.value).toBe("");
      await button("Clear secret");
      expect(actions()).toHaveLength(0);
      expect(container.textContent).not.toContain("Saved");
      await act(async () => {
        await store
          .getState()
          .setSecret("reading-list", "token", "private-value");
        await store
          .getState()
          .setSecret("reading-list", "legacy", "private-value");
      });
      await button("Update from folder");
      expect(dialog().textContent).toContain("1 modified");
      expect(dialog().textContent).toContain(
        "agent tool toggles will reset after update",
      );
      expect(dialog().textContent).toContain("Keeps saved secrets: token");
      expect(dialog().textContent).toContain("Removes unused secrets: legacy");
      expect(dialog().textContent).not.toContain("private-value");
      await button("Update & Trust");
      expect(host).toHaveBeenCalledWith(
        "extensions_install",
        expect.objectContaining({ expectedPreviousRevision: expectedRevision }),
      );
      expect(store.getState().extensions[0].installRevision).not.toBe(
        expectedRevision,
      );
      expect(container.textContent).toContain("1.1.0");
      expect(store.getState().extensions[0].enabledTools).toEqual([]);
      expect(
        (await store.getState().getSettings("reading-list")).secretKeysSet,
      ).toEqual(["token"]);
      await button("Expose tools to agents");
      await button("list_papers");
      await button("Update from folder");
      expect(dialog().textContent).not.toMatch(
        /toggles will reset|Removes unused secrets/,
      );
      await button("Update & Trust");
      expect(store.getState().extensions[0].enabledTools).toEqual([
        "list_papers",
      ]);
      expect(input("Collection").value).toBe("New papers");
      await act(async () => store.getState().setEnabled("reading-list", false));
      expect(
        container.querySelector('[aria-label="Manage extensions"]'),
      ).not.toBeNull();
      await button("Enable Reading List");
      window.history.replaceState(
        null,
        "",
        "/?settings=1&section=ext:reading-list",
      );
      await act(async () => root.render(<SettingsWindow key="custom" />));
      expect(input("Collection").value).toBe("New papers");
      const [installed] = store.getState().extensions;
      act(() =>
        store.setState({
          extensions: [
            {
              ...installed,
              manifest: null,
              trusted: false,
              status: "tampered",
              error: "Installed files changed.",
            },
          ],
        }),
      );
      expect(nav()).not.toContain("Reading List");
      const broken = container.querySelector(
        '[data-settings-row-id="manage-ext-reading-list"]',
      )!;
      expect(broken.textContent).toContain("Tampered");
      expect(
        broken.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled,
      ).toBe(true);
      expect(container.querySelector('[aria-label="Reviewer"]')).toBeNull();
      await act(async () => store.getState().refresh());
      await button("Reading List");
      const scroll =
        input("Collection").closest<HTMLElement>(".app-scrollbar")!;
      scroll.scrollTop = 135;
      await button("Remove");
      expect(dialog().textContent).toContain("saved secrets");
      await button("Remove", dialog());
      expect(scroll.scrollTop).toBe(0);
      expect(nav()).not.toContain("Reading List");
      expect(container.textContent).toContain(
        "No custom extensions installed.",
      );
    } finally {
      host.mockReset();
      folder.mockReset();
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
      act(() => store.setState(store.getInitialState(), true));
    }
  });

  it("shows validation diagnostics with no install action", async () => {
    const initial = useCustomExtensionsStore.getState();
    try {
      vi.mocked(openFolder).mockResolvedValueOnce("/invalid");
      useCustomExtensionsStore.setState({
        previewDraft: async () => ({
          valid: false,
          manifest: null,
          digest: null,
          capabilities: [],
          isUpdate: false,
          expectedPreviousRevision: null,
          baselineTampered: false,
          resetsAgentTools: false,
          retainedSecretKeys: [],
          removedSecretKeys: [],
          diagnostics: [
            { severity: "error", field: "id", message: "Invalid ID" },
          ],
          diff: {
            added: 0,
            removed: 0,
            modified: 0,
            unchanged: 0,
            truncated: false,
            files: [],
          },
        }),
      });
      clickButton("Manage");
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>(
            '[data-settings-row-id="install-extension"]',
          )!
          .click();
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain("Invalid ID");
      expect(
        Array.from(dialog.querySelectorAll("button"), (b) => b.textContent),
      ).toEqual(["Close"]);
    } finally {
      act(() => useCustomExtensionsStore.setState(initial));
    }
  });
  it("loads status before visiting Zotero and resyncs Hotkeys and search on focus", async () => {
    expect(refreshOnMount).toHaveBeenCalledOnce();
    clickButton("Hotkeys");
    const shortcut = () =>
      container.querySelector('[data-shortcut-action="zotero-quick-cite"]');
    expect(shortcut()).toBeNull();
    search("quick cite");
    expect(container.querySelector("nav")?.textContent).not.toContain(
      "Zotero Quick Cite",
    );
    refreshOnMount.mockImplementationOnce(async () => {
      useZoteroStore.setState({ status: connectedStatus });
      return connectedStatus;
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(refreshOnMount).toHaveBeenCalledTimes(2);
    expect(shortcut()).not.toBeNull();
    expect(container.querySelector("nav")?.textContent).toContain(
      "Zotero Quick Cite",
    );
  });

  it.each([
    "Local API",
    "Better BibTeX",
  ])("scrolls disabled %s results to the enable switch", async (query) => {
    search(query);
    clickButton(query);
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(
      container.querySelector('[data-settings-row-id="manage-ext-zotero"]'),
    );
  });

  it("routes initial and reused Settings windows to extension sections", async () => {
    window.history.replaceState(null, "", "/?settings=1&section=zotero");
    await act(async () => root.render(<SettingsWindow key="reopened" />));
    const section = () =>
      container.querySelector('[aria-label="Zotero settings"]');
    expect(section()).toBeNull();
    expect(
      container.querySelector('[data-settings-row-id="manage-ext-zotero"]'),
    ).not.toBeNull();
    act(() =>
      useZoteroStore.setState({
        status: connectedStatus,
        refreshStatus: async () => connectedStatus,
      }),
    );
    clickButton("Hotkeys");
    expect(section()).toBeNull();
    const navigate = vi
      .mocked(listen)
      .mock.calls.slice()
      .reverse()
      .find(([event]) => event === "settings-navigate")![1];
    await act(async () => {
      navigate({ event: "settings-navigate", id: 1, payload: "zotero" });
    });
    expect(section()).not.toBeNull();
  });

  it("preserves hidden overrides through Reset all and unassigns conflicts only after re-enable", async () => {
    const info = vi.spyOn(toast, "info");
    const overrides = () =>
      useSettingsStore.getState().keyboardShortcutOverrides;
    act(() =>
      useSettingsStore.setState({
        keyboardShortcutOverrides: {
          "zotero-quick-cite": "Alt+KeyJ",
          "new-window": null,
        },
      }),
    );
    clickButton("Hotkeys");
    clickButton("Reset all");
    expect(overrides()).toEqual({ "zotero-quick-cite": "Alt+KeyJ" });
    const recorder = container.querySelector<HTMLButtonElement>(
      '[data-shortcut-action="save-file"]',
    )!;
    act(() => recorder.click());
    expect(recorder.getAttribute("aria-pressed")).toBe("true");
    expect(recorder.classList).toContain("border-foreground");
    expect(recorder.className).not.toMatch(/ring-/);
    act(() => {
      recorder.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "j",
          code: "KeyJ",
          altKey: true,
        }),
      );
    });
    expect(overrides()).toEqual({
      "save-file": "Alt+KeyJ",
      "zotero-quick-cite": "Alt+KeyJ",
    });
    await reenableZotero();
    expect(overrides()).toEqual({
      "save-file": "Alt+KeyJ",
      "zotero-quick-cite": null,
    });
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("Zotero Quick Cite"),
    );
    info.mockRestore();
  });

  it("keeps Quick Cite unassigned when Save owns its default after re-enable", async () => {
    clickButton("Hotkeys");
    const recorder = container.querySelector<HTMLButtonElement>(
      '[data-shortcut-action="save-file"]',
    )!;
    act(() => recorder.click());
    act(() => {
      recorder.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "K",
          code: "KeyK",
          shiftKey: true,
          metaKey: isMacPlatform(),
          ctrlKey: !isMacPlatform(),
        }),
      );
    });
    await reenableZotero();
    clickButton("Hotkeys");
    const expected = {
      "save-file": "Mod+Shift+KeyK",
      "zotero-quick-cite": null,
    };
    expect(useSettingsStore.getState().keyboardShortcutOverrides).toEqual(
      expected,
    );
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Reset Zotero Quick Cite shortcut"]',
        )!
        .click(),
    );
    expect(useSettingsStore.getState().keyboardShortcutOverrides).toEqual(
      expected,
    );
    expect(
      container.querySelector('[data-shortcut-action="zotero-quick-cite"]')
        ?.textContent,
    ).toBe("Unassigned");
    expect(container.textContent).toContain("Already used by Save File.");
  });

  async function reenableZotero() {
    useZoteroStore.setState({
      updateConnectorSettings: async () => {
        useZoteroStore.setState({ status: connectedStatus });
        return connectedStatus;
      },
    });
    clickButton("Manage");
    const section = container;
    await act(async () =>
      section
        .querySelector<HTMLButtonElement>(
          '[aria-label="Enable Zotero extension"]',
        )!
        .click(),
    );
  }

  async function openZoteroSettings() {
    const button = Array.from(
      container.querySelectorAll<HTMLButtonElement>("nav button"),
    ).find((button) => button.textContent?.trim() === "Zotero");
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
    });
    const section = container.querySelector<HTMLElement>(
      'section[aria-label="Zotero settings"]',
    );
    if (!section) throw new Error("Missing Zotero settings");
    return section;
  }

  it("keeps core sections in order above enabled extensions", () => {
    act(() => useZoteroStore.setState({ status: connectedStatus }));
    const groups = Array.from(
      container.querySelectorAll("nav h2"),
      (heading) => [
        heading.textContent,
        ...Array.from(
          heading.parentElement!.querySelectorAll("button"),
          (button) => button.textContent,
        ),
      ],
    );
    expect(groups).toEqual([
      ["General", "Appearance", "Cat", "Agent", "Documents"],
      ["System", "Hotkeys", "Storage", "About"],
      ["Extensions", "Manage", "Zotero", "Spell Check"],
    ]);
  });

  it.each([
    ["rendering", "Documents"],
    ["documents", "Documents"],
    ["latex", "Documents"],
    ["markdown", "Documents"],
    ["compile", "Documents"],
    ["theme", "Documents"],
    ["keyboard", "Hotkeys"],
    ["shortcuts", "Hotkeys"],
    ["hotkeys", "Hotkeys"],
  ])("finds %s in the %s section", (query, section) => {
    search(query);
    expect(
      Array.from(
        container.querySelectorAll("nav button"),
        (button) => button.textContent,
      ),
    ).toContain(section);
  });

  it.each([
    ["pi", true, true, "codex"],
    ["antigravity", false, true, "claude"],
    ["pi", false, false, "codex"],
  ] as const)("opens Legacy models from %s with Codex %s and Claude %s", async (provider, codex, claude, expected) => {
    const { enabledProviders } = useSettingsStore.getState();
    try {
      window.history.replaceState(
        null,
        "",
        `/?section=agent&provider=${provider}`,
      );
      await act(async () => {
        useSettingsStore.setState({
          enabledProviders: { ...enabledProviders, codex, claude, pi: true },
        });
        root.render(<SettingsWindow key="legacy" />);
      });
      expect(
        container.querySelector('[data-settings-row-id="agent-custom-models"]'),
      ).toBeNull();
      vi.mocked(Element.prototype.scrollIntoView).mockClear();
      search("custom models");
      await act(async () => clickButton("Legacy models"));
      await act(async () => {
        await new Promise(requestAnimationFrame);
      });
      expect(
        container
          .querySelector(`#agent-tab-${expected}`)
          ?.getAttribute("aria-selected"),
      ).toBe("true");
      const row = container.querySelector(
        '[data-settings-row-id="agent-custom-models"]',
      )!;
      expect(row.firstElementChild?.classList).toContain("text-foreground");
      expect(
        vi.mocked(Element.prototype.scrollIntoView).mock.contexts,
      ).toContain(
        codex || claude
          ? row
          : container.querySelector(
              '[data-settings-row-id="agent-provider-tabs"]',
            ),
      );
    } finally {
      act(() => useSettingsStore.setState({ enabledProviders }));
    }
  });

  it("uses sentence case for matching settings while keeping the original search terms", () => {
    const { catDisplayMode, catStaticDisplay } = useSettingsStore.getState();
    try {
      act(() =>
        useSettingsStore.setState({
          catDisplayMode: "static",
          catStaticDisplay: "custom",
        }),
      );
      for (const [term, label] of [
        ["Custom Text", "Custom text"],
        ["Global Instructions", "Global instructions"],
        ["Update Channel", "Update channel"],
        ["Load Typora Themes", "Load Typora themes"],
      ]) {
        search(term);
        expect(
          Array.from(
            container.querySelectorAll("nav button > span:first-child"),
            (node) => node.textContent,
          ),
        ).toContain(label);
      }
    } finally {
      act(() =>
        useSettingsStore.setState({ catDisplayMode, catStaticDisplay }),
      );
    }
  });

  it("uses the keyboard outline without a shadow ring on both read-only instructions", async () => {
    await act(async () => clickButton("Agent"));
    vi.mocked(invoke).mockResolvedValueOnce("App instructions");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show app instructions"]',
        )!
        .click(),
    );
    const fields = container.querySelectorAll(
      "textarea[readonly][data-settings-instructions]",
    );
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      expect(field.classList).toContain("focus:border-border/45");
      expect(field.classList).not.toContain("focus-visible:ring-[3px]");
    }
  });

  it("opens the Antigravity provider and scrolls to its controls from search", async () => {
    search("antigravity");
    const model = Array.from(
      container.querySelectorAll<HTMLButtonElement>("nav button"),
    ).find((button) => button.textContent?.startsWith("Antigravity Model"));
    expect(model).toBeDefined();
    await act(async () => model!.click());
    expect(
      container
        .querySelector("#agent-tab-antigravity")
        ?.getAttribute("aria-selected"),
    ).toBe("true");
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(
      container.querySelector('[data-settings-row-id="agent-provider-tabs"]'),
    );
  });

  it("resets the content scroll when changing or reselecting a core section", () => {
    const content = container.querySelector<HTMLElement>(
      "main .app-scrollbar",
    )!;
    content.scrollTop = 150;
    clickButton("About");
    expect(content.scrollTop).toBe(0);
    expect(
      container.querySelector('[data-settings-row-id="about-version"]'),
    ).not.toBeNull();
    content.scrollTop = 75;
    clickButton("About");
    expect(content.scrollTop).toBe(0);
  });

  it.each([
    ["rendering", "rendering-markdown-math-engine"],
    ["keyboard", "keyboard-save-file"],
  ])("routes %s links and navigation events to the renamed section", async (section, row) => {
    window.history.replaceState(null, "", `/?settings=1&section=${section}`);
    await act(async () => root.render(<SettingsWindow key="reopened" />));
    const target = () =>
      container.querySelector(`[data-settings-row-id="${row}"]`);
    expect(target()).not.toBeNull();
    clickButton("Appearance");
    expect(target()).toBeNull();
    const navigate = vi
      .mocked(listen)
      .mock.calls.slice()
      .reverse()
      .find(([event]) => event === "settings-navigate")![1];
    await act(async () => {
      navigate({ event: "settings-navigate", id: 1, payload: section });
    });
    expect(target()).not.toBeNull();
  });

  it("hides empty groups during search", () => {
    const headings = () =>
      Array.from(
        container.querySelectorAll("nav h2"),
        (heading) => heading.textContent,
      );
    for (const query of ["extension", "zotero extension", "enable zotero"]) {
      search(query);
      expect(headings()).toEqual(["Extensions"]);
      expect(container.querySelector("nav")?.textContent).toContain(
        "Zotero extension",
      );
    }
  });

  it("routes disabled Spell Check settings to Manage and preserves the dictionary", async () => {
    const original = useSettingsStore.getState();
    try {
      act(() =>
        useSettingsStore.setState({
          spellCheck: true,
          spellingWords: ["Catalex"],
        }),
      );
      const groups = container.querySelectorAll("nav h2");
      expect(groups[0].parentElement?.textContent).not.toContain("Spell Check");
      expect(groups[2].textContent).toBe("Extensions");
      expect(groups[2].parentElement?.textContent).toContain("Spell Check");
      clickButton("Manage");
      const toggle = container.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label="Spell Check"]',
      )!;
      act(() => toggle.click());
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(useSettingsStore.getState().spellCheck).toBe(false);
      expect(groups[2].parentElement?.textContent).not.toContain("Spell Check");
      search("Personal Dictionary");
      clickButton("Personal Dictionary");
      await act(async () => {
        await new Promise(requestAnimationFrame);
      });
      const manageRow = container.querySelector(
        '[data-settings-row-id="manage-ext-spelling"]',
      )!;
      expect(
        vi.mocked(Element.prototype.scrollIntoView).mock.contexts,
      ).toContain(manageRow);
      search("");
      act(() => manageRow.querySelector("button")!.click());
      clickButton("Spell Check");
      expect(
        container.querySelector('[aria-label="Spelling language"]'),
      ).not.toBeNull();
      expect(container.querySelector('[role="switch"]')).toBeNull();
      clickButton("Appearance");
      search("Personal Dictionary");
      clickButton("Personal Dictionary");
      await act(async () => {
        await new Promise(requestAnimationFrame);
      });
      const row = container.querySelector(
        '[data-settings-row-id="personal-dictionary"]',
      )!;
      expect(
        vi.mocked(Element.prototype.scrollIntoView).mock.contexts,
      ).toContain(row);
      act(() =>
        row
          .querySelector<HTMLButtonElement>('[aria-label="Remove Catalex"]')!
          .click(),
      );
      expect(row.textContent).toContain("No added words");
    } finally {
      act(() => useSettingsStore.setState(original));
    }
  });

  it("moves the Zotero switch to Manage and returns there after external disable", async () => {
    const updateConnectorSettings = vi.fn(
      async (patch: {
        extensionEnabled?: boolean;
        mcpEnabled?: boolean;
        toolToggle?: { name: string; enabled: boolean };
      }) => {
        const current = useZoteroStore.getState().status ?? connectedStatus;
        const extensionEnabled =
          patch.extensionEnabled ?? current.extensionEnabled;
        const status: ZoteroStatus = {
          ...current,
          ...patch,
          extensionEnabled,
          connected: extensionEnabled,
        };
        useZoteroStore.setState({ status });
        return status;
      },
    );
    act(() =>
      useZoteroStore.setState({
        status: connectedStatus,
        refreshStatus: async () => connectedStatus,
        updateConnectorSettings,
      }),
    );
    const section = await openZoteroSettings();
    expect(
      section.querySelector('[aria-label="Enable Zotero extension"]'),
    ).toBeNull();
    clickButton("Manage");
    const toggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Enable Zotero extension"]',
    )!;
    await act(async () => toggle.click());
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      extensionEnabled: false,
    });
    expect(container.querySelector("nav")?.textContent).not.toContain("Zotero");
    await act(async () => toggle.click());
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      extensionEnabled: true,
    });
    expect((await openZoteroSettings()).textContent).toContain(
      "Local · Better BibTeX",
    );
    const zoteroSection = container.querySelector(
      '[aria-label="Zotero settings"]',
    )!;
    expect(zoteroSection.textContent).toContain("Agent tools (MCP)");
    const getItemToggle = zoteroSection.querySelector<HTMLButtonElement>(
      '[aria-label="zotero_get_item"]',
    )!;
    await act(async () => getItemToggle.click());
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      toolToggle: { name: "zotero_get_item", enabled: false },
    });
    const exposeToggle = zoteroSection.querySelector<HTMLButtonElement>(
      '[aria-label="Expose tools to agents"]',
    )!;
    await act(async () => exposeToggle.click());
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      mcpEnabled: false,
    });
    expect(getItemToggle.disabled).toBe(true);
    act(() => useZoteroStore.setState({ status: disabled }));
    expect(
      container.querySelector('[aria-label="Manage extensions"]'),
    ).not.toBeNull();
  });

  it.each([
    "available",
    "local_api_disabled",
    "not_running",
  ] as const)("offers inline Better BibTeX installation only with a reachable Local API (%s)", async (localStatus) => {
    const localAvailable = localStatus === "available";
    const next: ZoteroStatus = {
      ...connectedStatus,
      activeTransport: localAvailable ? "local" : "web",
      localStatus,
      localAvailable,
      bbtAvailable: false,
    };
    act(() =>
      useZoteroStore.setState({
        status: next,
        refreshStatus: async () => next,
      }),
    );
    const section = await openZoteroSettings();
    const row = section.querySelector('[data-settings-row-id="zotero-bbt"]')!;
    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(
      section.querySelector('[data-settings-row-id="zotero-bbt-status"]'),
    ).toBeNull();
    expect(section.textContent).not.toContain("Plugin");
    expect(toggle.disabled).toBe(false);
    if (localAvailable) {
      const install = toggle.previousElementSibling;
      expect(install).toBeInstanceOf(HTMLButtonElement);
      expect(install?.textContent).toBe("Install");
      expect(install?.previousElementSibling?.textContent).toBe("Not detected");
      (install as HTMLButtonElement).click();
      expect(openExternal).toHaveBeenCalledWith(
        "https://retorque.re/zotero-better-bibtex/",
      );
    } else {
      expect(toggle.parentElement?.children).toHaveLength(1);
      expect(toggle.parentElement?.textContent).toBe(toggle.textContent);
    }
  });

  it("aligns Zotero search, help, and plugin detection with connector settings", async () => {
    const refreshStatus = vi.fn(async () => {
      const current = useZoteroStore.getState().status ?? connectedStatus;
      useZoteroStore.setState({ status: current });
      return current;
    });
    const clearWebApiKey = vi.fn(async () => {
      const current = useZoteroStore.getState().status ?? connectedStatus;
      useZoteroStore.setState({
        status: {
          ...current,
          webConfigured: false,
          webUsername: null,
          webUserId: null,
        },
      });
    });
    const updateConnectorSettings = vi.fn(async (patch) => {
      const current = useZoteroStore.getState().status ?? connectedStatus;
      const nextPort =
        patch.localPort === null
          ? 23119
          : (patch.localPort ?? current.localPort);
      const nextLocalEnabled = patch.localEnabled ?? current.localEnabled;
      const nextBbtEnabled = patch.bbtEnabled ?? current.bbtEnabled;
      const nextWebEnabled = patch.webEnabled ?? current.webEnabled;
      const nextStatus: ZoteroStatus = {
        ...current,
        localEnabled: nextLocalEnabled,
        bbtEnabled: nextBbtEnabled,
        webEnabled: nextWebEnabled,
        localPort: nextPort,
        localEndpoint: `http://127.0.0.1:${nextPort}/api`,
        bbtEndpoint: `http://127.0.0.1:${nextPort}/better-bibtex/json-rpc`,
        localAvailable: nextLocalEnabled,
        bbtAvailable: nextLocalEnabled && nextBbtEnabled,
        activeTransport: nextLocalEnabled
          ? "local"
          : nextWebEnabled && current.webConfigured
            ? "web"
            : "none",
        connected:
          nextLocalEnabled || (nextWebEnabled && current.webConfigured),
      };
      useZoteroStore.setState({ status: nextStatus });
      return nextStatus;
    });
    act(() =>
      useZoteroStore.setState({
        status: connectedStatus,
        refreshStatus,
        clearWebApiKey,
        updateConnectorSettings,
        error: null,
      }),
    );

    // Search index includes Zotero row titles aligned with SettingsRow labels
    const searchInput = container.querySelector(
      'input[placeholder="Search settings"]',
    ) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(searchInput, "zotero");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const navSearchText = container.querySelector("nav")?.textContent ?? "";
    expect(navSearchText).toContain("Status");
    expect(navSearchText).toContain("Local API");
    expect(navSearchText).toContain("Local port");
    expect(navSearchText).toContain("Better BibTeX");
    expect(navSearchText).toContain("Web API");
    expect(navSearchText).toContain("API key");
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(searchInput, "");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const zoteroSection = await openZoteroSettings();
    const bbtRow = zoteroSection.querySelector(
      '[data-settings-row-id="zotero-bbt"]',
    )!;
    const bbtSwitch = bbtRow.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Use Better BibTeX"]',
    )!;

    // Group headers & single-line SettingsRows
    const rows = Array.from(
      zoteroSection.querySelectorAll("[data-settings-row-id]") ?? [],
    );
    expect(rows.map((row) => row.getAttribute("data-settings-row-id"))).toEqual(
      [
        "zotero-status",
        "zotero-local-api",
        "zotero-local-port",
        "zotero-bbt",
        "zotero-web-api",
        "zotero-web-api-key",
        "zotero-mcp",
        "zotero-tool-zotero_browse",
        "zotero-tool-zotero_search",
        "zotero-tool-zotero_get_item",
      ],
    );
    for (const row of rows) {
      expect(row.className).toContain("min-h-10");
    }

    const sectionText = zoteroSection.textContent ?? "";
    expect(sectionText).toContain("Overview");
    expect(sectionText).toContain("Status");
    expect(sectionText).toContain("Local · Better BibTeX");
    expect(sectionText).toContain("Local (Zotero Desktop)");
    expect(sectionText).toContain("Local API");
    expect(sectionText).toContain("Local port");
    expect(sectionText).toContain("Better BibTeX");
    expect(sectionText).toContain("Web API");
    expect(sectionText).toContain("API key");
    expect(sectionText).toContain("Connected as alice");
    expect(refreshStatus).toHaveBeenCalledTimes(1);

    // Zero redundant per-connector status badges or inline multi-line endpoint text
    expect(sectionText).not.toContain("Zotero Local API");
    expect(sectionText).not.toContain("Zotero Web API");
    expect(sectionText).not.toContain("Cloud fallback");
    expect(sectionText).not.toContain("http://127.0.0.1:23119");
    expect(sectionText).not.toContain("https://api.zotero.org");
    expect(sectionText).not.toContain("Plugin");
    const detector = bbtSwitch.previousElementSibling;
    expect(detector?.textContent).toBe("Detected");
    expect(
      detector?.querySelector('[aria-hidden="true"]')?.classList,
    ).toContain("bg-emerald-500");
    expect(bbtSwitch.parentElement?.children).toHaveLength(2);
    expect(sectionText).not.toContain("Not detected");
    expect(sectionText).not.toContain("Not running");
    expect(sectionText).not.toContain("Ready");
    expect(sectionText).not.toContain("No key");

    for (const id of [
      "zotero-local-port",
      "zotero-web-api",
      "zotero-web-api-key",
    ]) {
      const row = zoteroSection.querySelector(`[data-settings-row-id="${id}"]`);
      expect(row?.querySelector('[data-slot="tooltip-trigger"]')).toBeNull();
    }
    for (const [rowId, ariaLabel, tooltip] of [
      [
        "zotero-local-api",
        "About Local API",
        "Enable in Zotero → Settings → Advanced.",
      ],
      [
        "zotero-bbt",
        "About Better BibTeX",
        "Optional Zotero plugin for pinned citekeys.",
      ],
    ] as const) {
      const row = zoteroSection.querySelector(
        `[data-settings-row-id="${rowId}"]`,
      );
      const helpBtn = row?.querySelector(
        `button[aria-label="${ariaLabel}"]`,
      ) as HTMLButtonElement | null;
      expect(helpBtn).not.toBeNull();
      expect(helpBtn?.getAttribute("data-slot")).toBe("tooltip-trigger");
      expect(
        helpBtn?.querySelector("svg.lucide-circle-question-mark"),
      ).not.toBeNull();
      await act(async () => {
        helpBtn?.focus();
      });
      expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe(
        tooltip,
      );
      await act(async () => {
        helpBtn?.blur();
      });
    }

    const refreshBtn = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Refresh",
    );
    expect(refreshBtn).toBeDefined();
    await act(async () => {
      refreshBtn?.click();
    });
    expect(refreshStatus).toHaveBeenCalledTimes(2);

    // Toggle Better BibTeX OFF -> calls updateConnectorSettings({ bbtEnabled: false })
    // and updates Overview status cleanly without any per-row "Disabled" badge
    expect(bbtSwitch.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      bbtSwitch.click();
    });
    expect(updateConnectorSettings).toHaveBeenCalledWith({
      bbtEnabled: false,
    });
    expect(
      zoteroSection.querySelector('[data-settings-row-id="zotero-status"]')
        ?.textContent,
    ).toContain("Local");
    expect(bbtRow.textContent).not.toContain("Disabled");
    expect(bbtSwitch.parentElement?.children).toHaveLength(1);

    // Edit Local port with invalid value -> inline error, no update call
    const portInput = container.querySelector(
      'input[aria-label="Zotero local port"]',
    ) as HTMLInputElement | null;
    expect(portInput?.parentElement?.previousElementSibling?.textContent).toBe(
      "http://127.0.0.1:",
    );
    expect(portInput?.value).toBe("23119");
    expect(portInput?.parentElement?.querySelector("button")).toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(portInput, "70000");
      portInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      portInput?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(container.textContent).toContain("1 and 65535");
    expect(updateConnectorSettings).toHaveBeenCalledTimes(1);

    // Edit Local port with valid custom port -> commits and reveals Reset button
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(portInput, "23120");
      portInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      portInput?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      localPort: 23120,
    });
    expect(portInput?.value).toBe("23120");
    const resetPortBtn = portInput
      ?.closest('[data-settings-row-id="zotero-local-port"]')
      ?.querySelector("button");
    expect(resetPortBtn?.textContent).toBe("Reset");
    expect(resetPortBtn?.nextElementSibling).toBe(
      portInput?.parentElement?.parentElement,
    );
    await act(async () => {
      resetPortBtn?.click();
    });
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      localPort: null,
    });
    expect(portInput?.value).toBe("23119");

    await act(async () => {
      bbtSwitch.click();
    });
    expect(bbtSwitch.previousElementSibling?.textContent).toBe("Detected");

    // Disable Local API -> disables Better BibTeX switch and falls back to Web API
    const localSwitch = container.querySelector(
      'button[role="switch"][aria-label="Enable Zotero Local API"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      localSwitch?.click();
    });
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      localEnabled: false,
    });
    expect(bbtSwitch.disabled).toBe(true);
    expect(bbtSwitch.parentElement?.children).toHaveLength(1);
    expect(bbtRow.textContent).not.toContain("Requires Local API");
    expect(
      zoteroSection.querySelector('[data-settings-row-id="zotero-status"]')
        ?.textContent,
    ).toContain("Web · alice");

    // Disable Web API toggle -> Overview shows Not connected + single-line hint
    const webSwitch = container.querySelector(
      'button[role="switch"][aria-label="Enable Zotero Web API"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      webSwitch?.click();
    });
    expect(updateConnectorSettings).toHaveBeenLastCalledWith({
      webEnabled: false,
    });
    const disconnectedStatusText =
      zoteroSection.querySelector('[data-settings-row-id="zotero-status"]')
        ?.textContent ?? "";
    expect(disconnectedStatusText).toContain("Not connected");
    expect(disconnectedStatusText).toContain("Enable a connector below.");

    expect(disconnectedStatusText).not.toContain("Web API");

    const updateBtn = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Update…",
    );
    expect(updateBtn).toBeDefined();

    const clearBtn = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Clear",
    );
    expect(clearBtn).toBeDefined();
    await act(async () => {
      clearBtn?.click();
    });
    expect(clearWebApiKey).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Not configured");
    expect(container.textContent).toContain("Configure…");

    const statusText = () =>
      zoteroSection.querySelector('[data-settings-row-id="zotero-status"]')
        ?.textContent;
    const offline: ZoteroStatus = {
      ...connectedStatus,
      connected: false,
      activeTransport: "none",
      localAvailable: false,
      localStatus: "not_running",
      localPort: 23120,
      webEnabled: false,
      webConfigured: false,
    };
    act(() => useZoteroStore.setState({ status: offline }));
    expect(statusText()).toContain("Is Zotero open? (port 23120)");
    expect(statusText()).not.toContain("Web API");
    act(() =>
      useZoteroStore.setState({ status: { ...offline, webEnabled: true } }),
    );
    expect(statusText()).toContain("Web API key");
    act(() =>
      useZoteroStore.setState({
        status: { ...offline, localStatus: "local_api_disabled" },
      }),
    );
    expect(statusText()).toContain("Zotero Settings → Advanced");
    expect(statusText()).not.toContain("Is Zotero open?");
    act(() =>
      useZoteroStore.setState({
        status: { ...offline, localEnabled: false, webEnabled: true },
      }),
    );
    expect(statusText()).toContain("Add a Web API key");
    act(() => {
      useZoteroStore.setState({ status: null });
      useZoteroStore.setState({ isLoadingStatus: true });
    });
    expect(statusText()).toContain("Checking…");
    act(() =>
      useZoteroStore.setState({
        status: connectedStatus,
        isLoadingStatus: false,
      }),
    );
  });

  it("renders the shared CatCompanion preview in Settings → Cat and updates live", async () => {
    const previous = useSettingsStore.getState();
    try {
      await act(async () => clickButton("Cat"));
      const previewRow = container.querySelector(
        '[data-settings-row-id="cat-preview"]',
      );
      expect(previewRow).not.toBeNull();
      const cat = previewRow?.querySelector("[data-cat-companion]");
      expect(cat).not.toBeNull();
      expect(cat?.querySelector('img[src="/cat-leaf.svg"]')).not.toBeNull();

      act(() =>
        useSettingsStore.setState({
          catDisplayMode: "static",
          catStaticDisplay: "custom",
          catCustomText: "Meow 2026",
        }),
      );
      expect(cat?.textContent?.replace(/\u00A0/g, " ")).toContain("Meow 2026");

      act(() =>
        useSettingsStore.setState({
          catStaticDisplay: "hakimi",
        }),
      );
      expect(cat?.textContent?.replace(/\u00A0/g, " ")).toContain("南北绿豆");
    } finally {
      act(() =>
        useSettingsStore.setState({
          catDisplayMode: previous.catDisplayMode,
          catStaticDisplay: previous.catStaticDisplay,
          catCustomText: previous.catCustomText,
        }),
      );
    }
  });
});
