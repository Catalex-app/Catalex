import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

test("a collapsed composer updates pinned comments in inactive chat tabs", async ({
  page,
}) => {
  await page.goto("/?debug=comment-workspace");
  await expect(
    page.locator('.cm-inlineCommentCard[data-inline-comment-id="H-1"]').first(),
  ).toBeVisible();
  await page.evaluate(async () => {
    // @ts-expect-error Vite browser module
    const { useAgentChatStore } = await import(
      "/src/renderer/stores/agent-chat-store.ts"
    );
    // @ts-expect-error Vite browser module
    const { useDocumentStore } = await import(
      "/src/renderer/stores/document-store.ts"
    );
    useDocumentStore.setState({
      selectionRange: null,
      pdfSelectionContext: null,
      commentSelectionContext: null,
    });
    const state = useAgentChatStore.getState();
    const tab = state.tabs[0];
    useAgentChatStore.setState({
      chatProjectRoot: "/browser-demo/Comment Review",
      activeTabId: tab.id,
      tabs: [
        { ...tab, draft: { input: "", pinnedContexts: [] } },
        {
          ...tab,
          id: "background-comment",
          draft: {
            input: "",
            pinnedContexts: [
              {
                label: "H-1",
                filePath: "manuscript.md",
                selectedText: "",
                selectionPinned: true,
                comment: {
                  id: "H-1",
                  agent: false,
                  text: "Please clarify the baseline.",
                },
              },
            ],
          },
        },
      ],
    });
  });
  const pinnedCount = () =>
    page.evaluate(async () => {
      // @ts-expect-error Vite browser module
      const { useAgentChatStore } = await import(
        "/src/renderer/stores/agent-chat-store.ts"
      );
      return useAgentChatStore
        .getState()
        .tabs.find((tab: { id: string }) => tab.id === "background-comment")
        .draft.pinnedContexts.length;
    });
  await expect.poll(pinnedCount).toBe(1);
  await page.evaluate(async () => {
    const projectRoot = "/browser-demo/Comment Review";
    const before = JSON.parse(
      localStorage.getItem(`catalex-harness-comments:${projectRoot}`)!,
    )["manuscript.md"].find((c: { id: string }) => c.id === "H-1");
    // @ts-expect-error Vite browser module
    const { invoke } = await import("/src/renderer/lib/desktop/core.ts");
    await invoke("update_project_comment", {
      projectRoot,
      patch: {
        filePath: "manuscript.md",
        id: before.id,
        before,
        after: { ...before, resolved: true },
      },
    });
  });
  await expect.poll(pinnedCount).toBe(0);
});

// Uses the real editor and composer in the existing workspace harness.
test("live context follows deselection and pinned excerpts survive new selections @core", async ({
  page,
}) => {
  await page.goto("/?debug=input-transfer");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page
    .locator("[data-input-transfer-harness-overlay]")
    .evaluate((element) => element.remove());
  const chips = page.locator(
    '[data-chat-drawer-panel="true"] [data-selection-chip="true"]:visible',
  );
  const input = page.locator(
    '[data-chat-drawer-panel="true"] textarea:visible',
  );
  const select = async (text: string) => {
    expect(
      await page.evaluate(
        (text) => window.__selectInputTransferHarnessText?.(text),
        text,
      ),
    ).toBe(true);
  };
  await select("Hello harness");
  await expect(chips).toHaveCount(1);
  await input.fill("Compare these passages");
  await expect(chips).toHaveCount(1);
  await chips
    .getByRole("button", { name: "Pin selection", exact: true })
    .click();
  await expect(chips).toHaveAttribute("data-selection-pinned", "true");
  await select("document");
  await expect(chips).toHaveCount(2);
  await input.click();
  await expect(chips).toHaveCount(2);
  await saveEvidence(page, {
    path: "test-results/selection-context-pinned-and-live.png",
    fullPage: true,
  });
  // Reactivating the editor preserves its range; an arrow explicitly collapses it.
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ArrowRight");
  await expect(chips).toHaveCount(1);
  await expect(chips).toHaveAttribute("data-selection-pinned", "true");
  await select("Hello harness");
  await expect(chips).toHaveCount(1);
  await select("document");
  await expect(chips).toHaveCount(2);
  await chips
    .getByRole("button", { name: "Pin selection", exact: true })
    .click();
  await expect(chips.locator('[aria-label="Pinned selection"]')).toHaveCount(2);
  await chips.first().getByRole("button", { name: "Remove context" }).click();
  await expect(chips).toHaveCount(1);
  await input.fill("Remaining excerpt");
  await expect(chips).toHaveCount(1);
  await chips.getByRole("button", { name: "Remove context" }).click();
  await expect(chips).toHaveCount(0);
  expect(
    await page.evaluate(
      () => window.__getInputTransferHarnessSelectionState?.().selectionRange,
    ),
  ).toBeNull();
});

test("un-pinned editor selection clears when explicitly deselected", async ({
  page,
}) => {
  await page.goto("/?debug=input-transfer");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page.evaluate(() =>
    window.__selectInputTransferHarnessText?.("Hello harness"),
  );
  const chips = page.locator(
    '[data-chat-drawer-panel="true"] [data-selection-chip="true"]:visible',
  );
  await expect(chips).toHaveCount(1);
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ArrowRight");
  await expect(chips).toHaveCount(0);
});

test("pinned selections wrap and can still be removed in a narrow drawer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/?debug=input-transfer");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page
    .locator("[data-input-transfer-harness-overlay]")
    .evaluate((element) => element.remove());
  await page.evaluate(() =>
    window.__selectInputTransferHarnessText?.("Hello harness"),
  );
  const panel = page.locator('[data-chat-drawer-panel="true"]:visible');
  const row = panel.locator("[data-context-row-shell]");
  await expect(row.locator("[data-context-entry]")).toHaveCount(1);
  const chips = panel.locator('[data-selection-chip="true"]');
  await chips
    .getByRole("button", { name: "Pin selection", exact: true })
    .click();
  await page.evaluate(() =>
    window.__selectInputTransferHarnessText?.("document"),
  );
  await expect(chips).toHaveCount(2);
  await chips
    .getByRole("button", { name: "Pin selection", exact: true })
    .click();
  await page.evaluate(() =>
    window.__selectInputTransferHarnessText?.("Introduction"),
  );
  await expect(chips).toHaveCount(3);
  // Mini shows two rows at once. A third wrapped chip must be reachable by scrolling.
  await expect
    .poll(() =>
      row.evaluate((element) => element.scrollHeight > element.clientHeight),
    )
    .toBe(true);
  for (const chip of [chips.last(), chips.first()]) {
    await chip.scrollIntoViewIfNeeded();
    await expect(chip).toBeInViewport({ ratio: 0.95 });
    await expect(
      chip.getByRole("button", { name: "Remove context" }),
    ).toBeEnabled();
  }
  await chips.first().getByRole("button", { name: "Remove context" }).click();
  await expect(chips).toHaveCount(2);
  await expect(chips.locator('[aria-label="Pinned selection"]')).toHaveCount(1);
  await expect(
    chips.getByRole("button", { name: "Pin selection", exact: true }),
  ).toBeVisible();
});

test("starting a second selection reuses the live context entry", async ({
  page,
}) => {
  await page.goto("/?debug=input-transfer");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page.evaluate(() =>
    window.__selectInputTransferHarnessText?.("Hello harness"),
  );
  const row = page.locator(
    '[data-chat-drawer-panel="true"] [data-context-row-shell]',
  );
  const entry = row.locator("[data-context-entry]");
  const id = await entry.getAttribute("data-context-entry");
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ArrowRight");
  await page.evaluate(() =>
    window.__selectInputTransferHarnessText?.("document"),
  );
  await expect(entry).toHaveCount(1);
  await expect(entry).toHaveAttribute("data-context-entry", id!);
  await expect(entry).not.toHaveAttribute("data-context-presence", "exiting");
  await expect(
    entry.getByRole("button", { name: "Pin selection", exact: true }),
  ).toBeEnabled();
});

test("sending a prompt clears the live editor selection and does not re-attach it", async ({
  page,
}) => {
  await page.goto("/?debug=input-transfer");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page
    .locator("[data-input-transfer-harness-overlay]")
    .evaluate((element) => element.remove());
  await page.evaluate(async () => {
    const url = (path: string) =>
      performance
        .getEntriesByType("resource")
        .find((entry) => new URL(entry.name).pathname === path)?.name ?? path;
    const { useAgentChatStore } = await import(
      /* @vite-ignore */ url("/src/renderer/stores/agent-chat-store.ts")
    );
    const { useCodexSetupStore } = await import(
      /* @vite-ignore */ url("/src/renderer/stores/codex-setup-store.ts")
    );
    useCodexSetupStore.setState({
      status: "ready",
      modelsStatus: "ready",
      models: [
        {
          model: "fixture",
          display_name: "Fixture",
          description: "",
          supported_reasoning_efforts: [{ value: "medium", description: "" }],
          default_reasoning_effort: "medium",
          is_default: true,
        },
      ],
    });
    useAgentChatStore.setState({
      selectedCodexModel: "fixture",
      sendPrompt: async (
        prompt: string,
        context: unknown,
        _retry = false,
        onAccepted?: () => void,
      ) => {
        document.body.dataset.sentSelectionPrompt = JSON.stringify({
          prompt,
          context,
        });
        onAccepted?.();
      },
    });
  });
  expect(
    await page.evaluate(() =>
      window.__selectInputTransferHarnessText?.("Hello harness"),
    ),
  ).toBe(true);
  const chips = page.locator(
    '[data-chat-drawer-panel="true"] [data-selection-chip="true"]:visible',
  );
  const input = page.locator(
    '[data-chat-drawer-panel="true"] textarea:visible',
  );
  await expect(chips).toHaveCount(1);
  await input.fill("Polish this phrase");
  await input.press("Enter");
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.sentSelectionPrompt))
    .toBeTruthy();
  const sent = await page.evaluate(() =>
    JSON.parse(document.body.dataset.sentSelectionPrompt!),
  );
  expect(sent.prompt).toBe("Polish this phrase");
  expect(sent.context).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ selectedText: "Hello harness" }),
    ]),
  );
  await expect(chips).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__getInputTransferHarnessSelectionState?.().selectionRange,
      ),
    )
    .toBeNull();
  // Editing the document or switching tabs must not resurrect the sent selection.
  await page.evaluate(async () => {
    const url = (path: string) =>
      performance
        .getEntriesByType("resource")
        .find((entry) => new URL(entry.name).pathname === path)?.name ?? path;
    const { useDocumentStore } = await import(
      /* @vite-ignore */ url("/src/renderer/stores/document-store.ts")
    );
    const state = useDocumentStore.getState();
    const file = state.files.find((f: { id: string }) => f.id === "main.tex");
    state.updateFileContent("main.tex", `${file.content}\n% agent edit`);
  });
  await expect(chips).toHaveCount(0);
});

test("in-flight agent turn shows a neutral traveling gutter beam and minimap marker that tracks live edits and clears on finish", async ({
  page,
}) => {
  await page.goto("/?debug=input-transfer");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page
    .locator("[data-input-transfer-harness-overlay]")
    .evaluate((element) => element.remove());

  const gutters = page.locator(".cm-gutters");
  const lineNumbers = page.locator(".cm-lineNumbers");
  await expect(page.locator(".cm-gitChangeGutter")).toHaveCount(0);
  const [guttersBefore, lineNumbersBefore] = await Promise.all([
    gutters.boundingBox(),
    lineNumbers.boundingBox(),
  ]);
  expect(lineNumbersBefore!.x - guttersBefore!.x).toBeCloseTo(10, 1);

  await page.evaluate(async () => {
    const url = (path: string) =>
      performance
        .getEntriesByType("resource")
        .find((entry) => new URL(entry.name).pathname === path)?.name ?? path;
    const { useAgentChatStore } = await import(
      /* @vite-ignore */ url("/src/renderer/stores/agent-chat-store.ts")
    );
    const { useDocumentStore } = await import(
      /* @vite-ignore */ url("/src/renderer/stores/document-store.ts")
    );
    const { extractAgentWorkRanges } = await import(
      /* @vite-ignore */ url("/src/renderer/lib/agent-work-focus.ts")
    );
    const { useSettingsStore } = await import(
      /* @vite-ignore */ url("/src/renderer/stores/settings-store.ts")
    );
    useSettingsStore.setState({ tooltipHoverDelay: false });

    const doc = useDocumentStore.getState();
    const file = doc.files.find((f: { id: string }) => f.id === "main.tex")!;
    const start = file.content!.indexOf("Hello harness");
    const end = start + "Hello harness".length;
    const ranges = extractAgentWorkRanges(
      [
        {
          label: "@main.tex:5:1-5:14",
          filePath: "main.tex",
          selectedText: file.content!.slice(start, end),
        },
      ],
      doc.files,
      null,
    );
    const chat = useAgentChatStore.getState();
    const tabId = chat.activeTabId;
    useAgentChatStore.setState({
      isStreaming: true,
      tabs: chat.tabs.map((tab: any) =>
        tab.id === tabId
          ? {
              ...tab,
              title: "Polish introduction",
              provider: "codex",
              isStreaming: true,
              activeWorkRanges: ranges,
            }
          : tab,
      ),
    });
  });

  const bar = page.locator("[data-agent-work-bar]");
  await expect(bar).toHaveCount(1);
  await expect(bar).toHaveAttribute("data-agent-work-lines", "5-5");
  await expect(bar).toHaveAttribute(
    "aria-label",
    "Codex · Polish introduction",
  );
  await expect(page.locator(".cm-gitChangeGutter")).toHaveCount(0);
  const [guttersDuring, lineNumbersDuring, visualBarBox] = await Promise.all([
    gutters.boundingBox(),
    lineNumbers.boundingBox(),
    bar.locator(".cm-agentWorkBar").boundingBox(),
  ]);
  expect(lineNumbersDuring!.x).toBeCloseTo(lineNumbersBefore!.x, 1);
  expect(visualBarBox!.x - guttersDuring!.x).toBeCloseTo(4, 1);
  expect(visualBarBox!.width).toBeCloseTo(4, 1);

  const minimapMark = page.locator('[data-minimap-marker="working"]');
  await expect(minimapMark).toHaveCount(1);
  await expect(minimapMark).toHaveAttribute("data-minimap-line", "5");

  // Hovering the 4px gutter bar reveals the concise 1-line tooltip.
  await bar.hover();
  await expect(
    page.getByRole("tooltip", { name: "Codex · Polish introduction" }),
  ).toBeVisible();
  await saveEvidence(page, test.info().outputPath("agent-work-beam-light.png"));
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await saveEvidence(page, test.info().outputPath("agent-work-beam-dark.png"));
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // Inserting a line above slides both the beam and minimap marker down live.
  const content = page.locator(".cm-content");
  await content.click({ position: { x: 20, y: 10 } });
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(bar).toHaveAttribute("data-agent-work-lines", "6-6");
  await expect(minimapMark).toHaveAttribute("data-minimap-line", "6");

  // Finishing the turn removes both the gutter beam and minimap marker cleanly.
  await page.evaluate(async () => {
    const url = (path: string) =>
      performance
        .getEntriesByType("resource")
        .find((entry) => new URL(entry.name).pathname === path)?.name ?? path;
    const { useAgentChatStore } = await import(
      /* @vite-ignore */ url("/src/renderer/stores/agent-chat-store.ts")
    );
    const chat = useAgentChatStore.getState();
    chat._setStreaming(chat.activeTabId, false);
  });
  await expect(bar).toHaveCount(0);
  await expect(minimapMark).toHaveCount(0);
});

test("live and pinned editor excerpts follow edits while chat has focus", async ({
  page,
}) => {
  await page.goto("/?debug=input-transfer");
  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible();
  await page
    .locator("[data-input-transfer-harness-overlay]")
    .evaluate((node) => node.remove());
  const panel = page.locator('[data-chat-drawer-panel="true"]:visible');
  const chips = panel.locator('[data-selection-chip="true"]:visible');
  const input = panel.locator("textarea:visible");
  const toolbar = page.locator("[data-selection-toolbar]");
  const original = await editor.evaluate(async (node) => {
    // @ts-expect-error Vite browser module
    const { EditorView } = await import("/@id/@codemirror/view");
    const path = "/src/renderer/stores/document-store.ts";
    const { useDocumentStore } = await import(path);
    const view = EditorView.findFromDOM(node);
    Object.assign(window, { selectionTest: { view, store: useDocumentStore } });
    return view.state.doc.toString() as string;
  });
  const select = async (text: string) => {
    await page.evaluate((text) => {
      const { view } = (window as any).selectionTest;
      const anchor = view.state.doc.toString().indexOf(text);
      view.focus();
      view.dispatch({ selection: { anchor, head: anchor + text.length } });
    }, text);
    await expect(toolbar).toBeVisible();
  };
  const update = (content: string) =>
    page.evaluate((content) => {
      (window as any).selectionTest.store
        .getState()
        .updateFileContent("main.tex", content);
    }, content);
  const live = () =>
    page.evaluate(
      () => window.__getInputTransferHarnessSelectionState?.().selectionRange,
    );
  const pin = async () => {
    await chips
      .getByRole("button", { name: "Pin selection", exact: true })
      .click();
    await expect(chips).toHaveAttribute("data-selection-pinned", "true");
    await input.click();
    await expect(toolbar).toHaveCount(0);
  };

  await select("Hello harness");
  await pin();
  const pinnedEntry = panel.locator("[data-context-entry]").first();
  const pinnedEntryId = await pinnedEntry.getAttribute("data-context-entry");
  const shifted = `% heading\n${original}`;
  await update(shifted);
  await expect.poll(live).toMatchObject({
    label: "@main.tex:6:1-6:14",
    selectedText: "Hello harness",
  });
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText("@main.tex:6:1-6:14");
  await expect(panel.locator("[data-context-entry]")).toHaveCount(1);
  await expect(pinnedEntry).toHaveAttribute(
    "data-context-entry",
    pinnedEntryId!,
  );
  const edited = shifted.replace("Hello harness", "Hello new harness");
  await update(edited);
  await expect.poll(live).toMatchObject({
    label: "@main.tex:6:1-6:18",
    selectedText: "Hello new harness",
  });
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText("@main.tex:6:1-6:18");
  await expect(panel.locator("[data-context-entry]")).toHaveCount(1);
  await expect(pinnedEntry).toHaveAttribute(
    "data-context-entry",
    pinnedEntryId!,
  );
  await expect(input).toBeFocused();
  await expect(toolbar).toHaveCount(0);
  await select("Introduction");
  await input.click();
  await expect(chips).toHaveCount(2);
  await expect(chips.last()).toContainText("@main.tex:5:10-5:22");
  await saveEvidence(page, {
    path: "test-results/selection-updated-main.png",
    animations: "disabled",
  });
  await update(
    edited.replace("Hello new harness", "").replace("Introduction", ""),
  );
  await expect.poll(live).toBeNull();
  await expect(chips).toHaveCount(0);
  await update(original);
  await expect(editor).toContainText("Hello harness");
  await select("Hello harness");
  await pin();
  await page.evaluate(() => {
    const { view } = (window as any).selectionTest;
    view.dispatch({
      changes: { from: view.state.selection.main.from + 5, insert: "!" },
    });
  });
  await expect.poll(live).toMatchObject({ selectedText: "Hello! harness" });
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(live).toMatchObject({ selectedText: "Hello harness" });
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText("@main.tex:5:1-5:14");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(live).toMatchObject({ selectedText: "Hello! harness" });
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText("@main.tex:5:1-5:15");
  await input.click();
  await update("A different document with unrelated text.");
  await expect.poll(live).toBeNull();
  await expect(chips).toHaveCount(0);
  await expect(toolbar).toHaveCount(0);

  for (const owner of ["pdfSelectionContext", "commentSelectionContext"]) {
    await select("different");
    await input.click();
    await page.evaluate((key) => {
      const { store, view } = (window as any).selectionTest;
      const badge = {
        label: "Other selection",
        filePath: "main.tex",
        selectedText: "quote",
      };
      if (key === "pdfSelectionContext")
        store.getState().setPdfSelectionContext(badge);
      else store.getState().setCommentSelectionContext(badge);
      store.getState().setContent(`x${view.state.doc.toString()}`);
    }, owner);
    await expect(editor).toContainText(
      owner === "pdfSelectionContext" ? "xA different" : "xxA different",
    );
    expect(
      await page.evaluate(
        (key) =>
          (window as any).selectionTest.store.getState()[key]?.selectedText,
        owner,
      ),
    ).toBe("quote");
    await expect(toolbar).toHaveCount(0);
  }
});

test("a fresh turn validates excerpts against source while another chat's draft is open", async ({
  page,
}) => {
  await page.goto("/?debug=agent-file-review&textReview");
  await expect(page.locator("[data-proposed-changes-panel]")).toBeVisible();
  const prompt = await page.evaluate(async () => {
    const chatPath = "/src/renderer/stores/agent-chat-store.ts";
    const bridgePath = "/src/renderer/lib/desktop/bridge.ts";
    const { useAgentChatStore } = await import(chatPath);
    const bridge = (await import(bridgePath)).browserHarness();
    const invoke = bridge.invoke;
    const chat = useAgentChatStore.getState();
    const review = chat.tabs[0].agentWorkspace;
    const tabId = chat.createTab();
    // This demo normally only resumes the existing draft.
    bridge.invoke = (command: string, ...args: unknown[]) =>
      command === "prepare_agent_workspace"
        ? {
            ...review,
            sessionId: "fresh",
            tabId,
            status: "active",
            candidateRoot: "/browser-demo/fresh",
          }
        : invoke(command, ...args);
    const excerpt = (selectedText: string) => ({
      filePath: "manuscript.md",
      label: "@manuscript.md:3:5-3:12",
      selectedText,
    });
    await useAgentChatStore
      .getState()
      .sendPrompt("Compare", [excerpt("initial"), excerpt("revised")]);
    const state = await invoke("demo_state");
    return state.submittedPrompts[0];
  });
  expect(prompt).toContain(
    "Range: line 3, column 5 to line 3, column 12\nText:\ninitial",
  );
  expect(prompt).toMatch(
    /Range \(captured snapshot.*locate by Text\): line 3, column 5 to line 3, column 12\nText:\nrevised/,
  );
  await expect(page.locator("[data-proposed-changes-panel]")).toBeVisible();
});

test("a queued editor excerpt sends its original text with a stale range warning", async ({
  page,
}) => {
  await page.goto("/?debug=agent-file-review&textReview&queueDemo");
  await expect(
    page.locator('[data-chat-drawer-panel="true"] [data-chat-prompt-queue] li'),
  ).toHaveCount(2);
  const captured = await page.evaluate(async () => {
    const chatPath = "/src/renderer/stores/agent-chat-store.ts";
    const docPath = "/src/renderer/stores/document-store.ts";
    const { useAgentChatStore } = await import(chatPath);
    const { useDocumentStore } = await import(docPath);
    const chat = useAgentChatStore.getState();
    const tab = chat.tabs.find((t: any) => t.id === chat.activeTabId);
    for (const item of tab.queuedPrompts)
      chat.removeQueuedPrompt(tab.id, item.id);
    const doc = useDocumentStore.getState();
    const file = doc.files.find((f: any) => f.id === "manuscript.md");
    const start = file.content.indexOf("Figure review");
    doc.setActiveFile(file.id);
    doc.setSelectionRange({ start, end: start + "Figure review".length });
    chat.enqueuePrompt(tab.id, "Check title");
    doc.setSelectionRange(null);
    // A refinement reloads the source tree from the demo's in-memory disk.
    const fsPath = "/src/renderer/lib/desktop/fs.ts";
    await (await import(fsPath)).writeTextFile(
      file.absolutePath,
      file.content.replace("Figure review", "Changed title"),
    );
    await doc.refreshFiles();
    return useAgentChatStore.getState().tabs.find((t: any) => t.id === tab.id)
      .queuedPrompts[0].context;
  });
  expect(captured).toEqual([
    expect.objectContaining({
      label: "@manuscript.md:1:3-1:16",
      selectedText: "Figure review",
    }),
  ]);
  await page
    .getByRole("button", { name: "Finish first turn", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const path = "/src/renderer/lib/desktop/bridge.ts";
        const state = await (await import(path))
          .browserHarness()
          .invoke("demo_state");
        return state.submittedPrompts[0];
      }),
    )
    .toMatch(
      /Range \(captured snapshot.*locate by Text\): line 1, column 3 to line 1, column 16\nText:\nFigure review/,
    );
  await expect(page.locator("[data-agent-work-bar]")).toHaveCount(0);
});
