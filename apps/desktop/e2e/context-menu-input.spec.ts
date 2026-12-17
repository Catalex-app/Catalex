import { expect, test, type Locator, type Page } from "@playwright/test";

async function prepareChatTabs(page: Page) {
  const panel = page.locator('[data-chat-drawer-panel="true"]');
  await expect(panel.locator("[data-chat-tab-strip]")).toBeVisible();
  await page.evaluate(async () => {
    const { useAgentChatStore: store } = await import(
      /* @vite-ignore */ "/src/renderer/stores/agent-chat-store.ts"
    );
    const base = store.getState().tabs[0];
    const tabs = ["First", "Second", "Third"].map((title) => ({
      ...base,
      id: title,
      title,
      archived: false,
      messages: [
        {
          type: "user",
          message: { content: [{ type: "text", text: "Earlier request" }] },
        },
      ],
      agentWorkspace: null,
      isStreaming: false,
      isSettling: false,
      turnPhase: null,
      pauseState: null,
      pendingQuestion: null,
      queuedPrompts: [],
    }));
    store.setState({
      tabs,
      activeTabId: "First",
      messages: tabs[0].messages,
      isStreaming: false,
      archiveTab: async (id: string) =>
        store.setState((state: any) => ({
          tabs: state.tabs.filter((tab: any) => tab.id !== id),
        })),
    });
  });
  return panel;
}

async function clickPosition(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + 4, box.y + 4);
}

for (const surface of ["sidebar", "popup", "half"] as const) {
  test(`${surface}: outside click only dismisses, next click works`, async ({
    page,
  }) => {
    await page.goto(
      surface === "half"
        ? "/?onboarding-demo&project"
        : "/?debug=session-navigation",
    );
    let source: Locator;
    let target: Locator;
    if (surface === "half") {
      await prepareChatTabs(page);
      source = page.locator('[data-chat-tab="First"]');
      target = page.locator('[data-chat-tab="Second"]');
    } else {
      if (surface === "popup")
        await page.getByRole("button", { name: "Session history" }).click();
      const region =
        surface === "sidebar"
          ? page.getByTestId("vibe-sessions")
          : page.locator('[data-slot="dropdown-menu-content"]');
      source = region.getByRole(surface === "sidebar" ? "button" : "menuitem", {
        name: /Background review/,
      });
      target = region.getByRole(surface === "sidebar" ? "button" : "menuitem", {
        name: /Saved conversation/,
        includeHidden: true,
      });
    }
    await source.click({ button: "right" });
    const menu = page.locator(
      '[data-slot="context-menu-content"][data-state="open"]',
    );
    await expect(menu).toHaveCount(1);
    await clickPosition(page, target);
    await expect(menu).toHaveCount(0);
    if (surface === "half")
      await expect(target).toHaveAttribute("data-active", "false");
    else
      await expect(page.getByTestId("active-title")).toHaveText(
        "Background review",
      );
    await expect(
      page.locator('[data-slot="context-menu-content"]'),
    ).toHaveCount(0);
    await target.click();
    if (surface === "half")
      await expect(target).toHaveAttribute("data-active", "true");
    else
      await expect(page.getByTestId("active-title")).toHaveText(
        "Saved conversation",
      );
    await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  });
}

test("one menu owns keys and releases shortcuts after Escape @core", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  await page.evaluate(() => {
    (window as any).backgroundKeys = [];
    window.addEventListener("keydown", (event) =>
      (window as any).backgroundKeys.push(event.key),
    );
    // Capture shortcuts are guarded before application handlers as well.
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey)
          (window as any).backgroundKeys.push("capture-shortcut");
      },
      true,
    );
  });
  await page.getByText("Existing file menu").click({ button: "right" });
  const menu = page.locator(
    '[data-slot="context-menu-content"][data-state="open"]',
  );
  await expect(menu).toHaveCount(1);
  await rightClick(
    page,
    page.getByRole("link", { name: "Reference link", includeHidden: true }),
  );
  await expect(menu).toHaveCount(1);
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("m");
  await expect(
    menu.getByRole("menuitem", { name: "Move to Trash" }),
  ).toBeFocused();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(menu).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => (window as any).backgroundKeys))
    .toEqual([]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.getByRole("textbox", { name: "Text input", exact: true }).click();
  await page.keyboard.press("x");
  await expect
    .poll(() => page.evaluate(() => (window as any).backgroundKeys))
    .toContain("x");
});

async function rightClick(page: Page, target: Locator) {
  const bounds = (await target.boundingBox())!;
  await page.mouse.click(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2,
    { button: "right" },
  );
}

test(`half-mode keeps one menu and releases it on dismissal, action, and unmount`, async ({
  page,
}) => {
  await page.goto("/?onboarding-demo&project");
  const panel = await prepareChatTabs(page);
  const first = panel.locator('[data-chat-tab="First"]');
  const second = panel.locator('[data-chat-tab="Second"]');
  const third = panel.locator('[data-chat-tab="Third"]');
  const menus = page.locator(
    '[data-slot="context-menu-content"][data-state="open"]',
  );
  await rightClick(page, first);
  await expect(menus).toHaveCount(1);
  const originalPosition = await menus.boundingBox();
  for (const other of [second, third, first]) {
    await rightClick(page, other);
    await expect(menus).toHaveCount(1);
    await expect(first).toHaveAttribute("data-context-menu-open", "true");
    await expect(second).not.toHaveAttribute("data-context-menu-open", "true");
    await expect(third).not.toHaveAttribute("data-context-menu-open", "true");
    expect(await menus.boundingBox()).toEqual(originalPosition);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-slot="context-menu-content"]')).toHaveCount(
    0,
  );
  await rightClick(page, second);
  await expect(second).toHaveAttribute("data-context-menu-open", "true");
  await page.mouse.click(1200, 100);
  await expect(page.locator('[data-slot="context-menu-content"]')).toHaveCount(
    0,
  );
  await rightClick(page, third);
  await page
    .getByRole("menuitem", { name: "Archive chat", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Confirm", exact: true }).click();
  await expect(third).toHaveCount(0);
  await expect(page.locator('[data-slot="context-menu-content"]')).toHaveCount(
    0,
  );
  await rightClick(page, second);
  await expect(second).toHaveAttribute("data-context-menu-open", "true");
  await page.evaluate(async () => {
    const { useAgentChatStore: store } = await import(
      /* @vite-ignore */ "/src/renderer/stores/agent-chat-store.ts"
    );
    store.setState((state: any) => ({
      tabs: state.tabs.filter((tab: any) => tab.id !== "Second"),
    }));
  });
  await expect(page.locator('[data-slot="context-menu-content"]')).toHaveCount(
    0,
  );
  await rightClick(page, first);
  await expect(first).toHaveAttribute("data-context-menu-open", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  await first.getByRole("button").click();
});

test("context menu guards are independent between windows", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  for (const target of [page, other]) {
    await target.goto("/?debug=context-menu");
    await target
      .getByRole("link", { name: "Reference link" })
      .click({ button: "right" });
    await expect(
      target.getByRole("menuitem", { name: "Open Link", exact: true }),
    ).toBeVisible();
  }
  await other.close();
  await expect(
    page.getByRole("menuitem", { name: "Open Link", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
});
for (const kind of ["session", "file", "folder"] as const) {
  test(`${kind} menu leaves selection intact and releases its source after Escape and outside dismissal`, async ({
    page,
  }) => {
    await page.goto(
      kind === "session"
        ? "/?debug=session-navigation"
        : "/?debug=sidebar-animation&trash-confirmation",
    );
    const source =
      kind === "session"
        ? page
            .getByTestId("vibe-sessions")
            .getByRole("button", {
              name: /Saved conversation/,
              includeHidden: true,
            })
            .locator("..")
        : kind === "file"
          ? page.locator('[data-sidebar-file-id="references.bib"]')
          : page.locator('[data-sidebar-folder-id="chapters"]');
    await expect(source).toBeVisible();
    await source.click({ button: "right" });
    const menu = page.locator(
      '[data-slot="context-menu-content"][data-state="open"]',
    );
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem").first().hover();
    if (kind === "session")
      await expect(page.getByTestId("active-title")).toHaveText(
        "Background review",
      );
    // Folder rows live inside the context-menu trigger.
    const trigger = kind === "folder" ? source.locator("..") : source;
    await expect(trigger).toHaveAttribute("data-context-menu-open", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).not.toHaveAttribute("data-context-menu-open", "true");
    await source.click({ button: "right" });
    await expect(menu).toBeVisible();
    await page.mouse.click(1200, 650);
    await expect(menu).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
    await expect(trigger).not.toHaveAttribute("data-context-menu-open", "true");
    if (kind === "session") {
      await source.getByRole("button", { name: /Saved conversation/ }).click();
      await expect(page.getByTestId("active-title")).toHaveText(
        "Saved conversation",
      );
    } else if (kind === "folder") {
      const expanded = await source.getAttribute("aria-expanded");
      await source.click();
      await expect(source).toHaveAttribute(
        "aria-expanded",
        expanded === "true" ? "false" : "true",
      );
    } else {
      await source
        .getByRole("button", { name: "references.bib", exact: true })
        .click();
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const { useDocumentStore } = await import(
              /* @vite-ignore */ "/src/renderer/stores/document-store.ts"
            );
            return useDocumentStore.getState().activeFileId;
          }),
        )
        .toBe("references.bib");
    }
  });
}
