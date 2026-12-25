// @ts-nocheck
import { test, expect } from "@playwright/test";

for (const paused of [false, true]) {
  test(`expanded ${paused ? "paused" : "idle"} tabs require archive confirmation`, async ({
    page,
  }) => {
    await page.goto("/?debug=agent-file-review");
    await page
      .getByRole("button", { name: "Toggle drawer", exact: true })
      .waitFor();
    const drawer = page.locator("[data-chat-drawer-panel]");
    if ((await drawer.getAttribute("data-chat-drawer-mode")) === "mini") {
      await drawer
        .getByRole("button", { name: "Toggle drawer", exact: true })
        .click();
    }
    await expect(drawer.locator("[data-chat-tab-strip]")).toBeVisible();
    await page.evaluate(async (paused) => {
      const { useAgentChatStore: s } = await import(
        /* @vite-ignore */ "/src/renderer/stores/agent-chat-store.ts"
      );
      const state = s.getState();
      const original = state.tabs.find((t) => t.id === state.activeTabId);
      const idle = {
        ...original,
        id: "archive-fixture",
        provider: "antigravity",
        title: "Completed experiment",
        agentWorkspace: paused ? original.agentWorkspace : null,
        isStreaming: false,
        isSettling: false,
        turnPhase: null,
        pauseState: paused ? "paused" : null,
      };
      window.archiveCalls = [];
      s.setState({
        tabs: [...state.tabs, idle],
        archiveTab: async (id) => {
          window.archiveCalls.push(id);
          s.setState({
            tabs: s
              .getState()
              .tabs.map((t) => (t.id === id ? { ...t, archived: true } : t)),
          });
        },
      });
    }, paused);
    const tab = page.locator(
      '[data-chat-drawer-panel] [data-chat-tab="archive-fixture"]',
    );
    await expect(tab).toBeVisible();
    const icon = tab.locator('[data-provider-icon="antigravity"]');
    if (paused) await expect(icon).toHaveCount(0);
    else await expect(icon).toBeVisible();
    for (const patch of [
      { isStreaming: true },
      { isSettling: true },
      { turnPhase: "starting" },
      { pauseState: "pausing" },
    ]) {
      await page.evaluate(async (patch) => {
        const { useAgentChatStore: s } = await import(
          /* @vite-ignore */ "/src/renderer/stores/agent-chat-store.ts"
        );
        s.setState({
          tabs: s
            .getState()
            .tabs.map((t) =>
              t.id === "archive-fixture" ? { ...t, ...patch } : t,
            ),
        });
      }, patch);
      if (patch.isStreaming) await expect(icon).toHaveCount(0);
      await tab.click({ button: "right" });
      await expect(
        page.getByRole("menuitem", { name: "Archive chat", exact: true }),
      ).toBeDisabled();
      await page.keyboard.press("Escape");
      await page.evaluate(async (paused) => {
        const { useAgentChatStore: s } = await import(
          /* @vite-ignore */ "/src/renderer/stores/agent-chat-store.ts"
        );
        s.setState({
          tabs: s.getState().tabs.map((t) =>
            t.id === "archive-fixture"
              ? {
                  ...t,
                  isStreaming: false,
                  isSettling: false,
                  turnPhase: null,
                  pauseState: paused ? "paused" : null,
                }
              : t,
          ),
        });
      }, paused);
    }
    await tab.hover();
    await tab.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Archive chat", exact: true })
      .click();
    await expect(
      page.getByRole("menuitem", { name: "Confirm", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    if ((await page.evaluate(() => window.archiveCalls)).length)
      throw Error("Cancel archived tab");
    await tab.hover();
    await tab.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Archive chat", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Confirm", exact: true }).click();
    await expect(tab).toHaveCount(0);
    const calls = await page.evaluate(() => window.archiveCalls);
    if (calls.length !== 1 || calls[0] !== "archive-fixture")
      throw Error("Wrong archive target");
  });
}

for (const active of [true, false]) {
  test(`confirms archive in the menu without resizing a short rightmost ${active ? "active" : "inactive"} chat`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    if (!active) await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/?onboarding-demo&project");
    const panel = page.locator('[data-chat-drawer-panel="true"]');
    await expect(panel.locator("[data-chat-tab-strip]")).toBeVisible();
    await page.evaluate(async (active) => {
      const { useAgentChatStore: store } = await import(
        /* @vite-ignore */ "/src/renderer/stores/agent-chat-store.ts"
      );
      const base = store.getState().tabs[0];
      const tabs = Array.from({ length: 7 }, (_, index) => ({
        ...base,
        id: `archive-scroll-${index}`,
        title: index === 6 ? "Hi" : `Earlier conversation ${index + 1}`,
        messages: [
          {
            type: "user",
            message: { content: [{ type: "text", text: "Earlier request" }] },
          },
        ],
        history: undefined,
        agentWorkspace: null,
        isStreaming: false,
        isSettling: false,
        turnPhase: null,
        pauseState: null,
        pendingQuestion: null,
        queuedPrompts: [],
        archived: false,
      }));
      window.archiveScrollCalls = [];
      store.setState({
        tabs,
        activeTabId: active ? tabs[6].id : tabs[0].id,
        messages: tabs[0].messages,
        isStreaming: false,
        archiveTab: async (id: string) => {
          window.archiveScrollCalls.push(id);
        },
      });
    }, active);
    const tab = panel.locator('[data-chat-tab="archive-scroll-6"]');
    const strip = panel.locator("[data-chat-tab-strip]");
    const viewport = strip.locator("..");
    // Settle automatic selection scrolling, then expose the short final tab.
    await expect
      .poll(() =>
        tab.evaluate((element) => element.getBoundingClientRect().width),
      )
      .toBeLessThan(132);
    await viewport.evaluate((element) =>
      element.scrollTo({ left: element.scrollWidth, behavior: "instant" }),
    );
    await tab.hover();
    const initialWidth = (await tab.boundingBox())!.width;
    const initialLeft = await viewport.evaluate(
      (element) => element.scrollLeft,
    );
    await tab.click({ button: "right" });
    const menu = page.locator(
      '[data-slot="context-menu-content"][data-state="open"]',
    );
    await menu.getByRole("menuitem").first().hover();
    await page
      .getByRole("menuitem", { name: "Archive chat", exact: true })
      .click();
    const confirm = page.getByRole("menuitem", {
      name: "Confirm",
      exact: true,
    });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    expect((await tab.boundingBox())!.width).toBe(initialWidth);
    expect(await viewport.evaluate((element) => element.scrollLeft)).toBe(
      initialLeft,
    );
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => window.archiveScrollCalls)).toEqual([]);
    await tab.click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Archive chat", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("menuitem", { name: "Archive chat", exact: true })
      .press("Enter");
    await expect(confirm).toBeVisible();
    await confirm.press("Enter");
    expect(await page.evaluate(() => window.archiveScrollCalls)).toEqual([
      "archive-scroll-6",
    ]);
  });
}
