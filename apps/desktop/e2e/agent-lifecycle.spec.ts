import { expect, test, type Page } from "@playwright/test";

async function reopenProject(page: Page) {
  await page
    .getByRole("button", { name: "Back to welcome", exact: true })
    .click();
  await expect(page.getByTestId("welcome")).toBeVisible();
  await page
    .getByRole("button", { name: "Reopen project", exact: true })
    .click();
}

for (const provider of ["claude", "codex"] as const) {
  const url = `/?debug=agent-pause&provider=${provider}`;

  test(`manual Stop ends ${provider} without a paused return on reopening`, async ({
    page,
  }) => {
    await page.goto(url);
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(
      page.getByRole("button", { name: "Stopping…", exact: true }),
    ).toBeDisabled();
    await expect(page.getByTestId("pause-status")).toHaveText("idle");
    await expect(
      page.getByRole("button", { name: "Continue", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Send", exact: true }),
    ).toBeDisabled();
    await expect(page.getByTestId("provider-calls")).toHaveText(
      `cancel_${provider}_execution (pause-tab)`,
    );
    await reopenProject(page);
    const saved = await page.evaluate(() => {
      const state = (window as any).__agentPauseChatStore.getState();
      const stopped = state.tabs.find((tab: any) => tab.id === "pause-tab");
      return {
        focus: state.activeTabId,
        paused: stopped.pauseState,
        archived: stopped.archived,
        messages: stopped.history?.total ?? stopped.messages.length,
        workspace: stopped.agentWorkspace,
      };
    });
    expect(saved).toMatchObject({
      paused: null,
      archived: false,
      workspace: null,
    });
    expect(saved.messages).toBe(2);
    expect(saved.focus).not.toBe("pause-tab");
    await expect(
      page.getByRole("button", { name: "Continue", exact: true }),
    ).toHaveCount(0);
    await page.evaluate(async () => {
      const store = (window as any).__agentPauseChatStore.getState();
      await store.loadHistory("pause-tab");
      store.setActiveTab("pause-tab");
    });
    await expect(
      page.getByText("Review the introduction and improve its clarity.", {
        exact: true,
      }),
    ).toBeVisible();
  });

  test(`closing running ${provider} work restores a paused chat and explicit Continue @release`, async ({
    page,
  }) => {
    await page.goto(url);
    await expect(
      page.getByRole("button", { name: "Stop", exact: true }),
    ).toBeVisible();
    await reopenProject(page);
    await expect(page.getByTestId("pause-status")).toHaveText("paused");
    const resume = page.getByRole("button", { name: "Continue", exact: true });
    await expect(resume).toBeEnabled();
    await expect(
      page.getByText("Review the introduction and improve its clarity.", {
        exact: true,
      }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as any).__agentPauseChatStore.getState().activeTabId,
      ),
    ).toBe("pause-tab");
    await resume.click();
    await expect(page.getByTestId("provider-calls")).toContainText(
      `resume_${provider}_code (native-session)`,
    );
    await expect(page.getByTestId("pause-status")).toHaveText("working");
  });

  test(`Reconnect leaves interrupted ${provider} work paused until explicit Continue`, async ({
    page,
  }) => {
    await page.goto(url);
    await expect(
      page.getByRole("button", { name: "Stop", exact: true }),
    ).toBeVisible();
    await page.evaluate(async (provider) => {
      const host = window as any;
      const store = host.__agentPauseChatStore;
      const tabId = store.getState().activeTabId;
      host.reconnectCalls = [];
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = (command: string, args: any) => {
        host.reconnectCalls.push(command);
        return original(command, args);
      };
      store.getState()._setError(tabId, "Connection lost during this turn");
      await original("plugin:event|emit", {
        event: `${provider}-complete`,
        payload: { tab_id: tabId, success: false },
      });
    }, provider);
    const error = page.locator("[data-chat-error-composer]");
    await expect(error).toContainText("Connection lost during this turn");
    await error.getByRole("button", { name: "Reconnect", exact: true }).click();
    await expect(error).toHaveCount(0);
    await expect(page.getByTestId("pause-status")).toHaveText("paused");
    const resume = page.getByRole("button", { name: "Continue", exact: true });
    await expect(resume).toBeEnabled();
    expect(
      await page.evaluate(() =>
        (window as any).reconnectCalls.filter((command: string) =>
          /^(execute|resume)_(claude|codex)_code$/.test(command),
        ),
      ),
    ).toEqual([]);
    const state = await page.evaluate(() => {
      const store = (window as any).__agentPauseChatStore.getState();
      const tab = store.tabs.find((tab: any) => tab.id === store.activeTabId);
      return { workspace: tab.agentWorkspace, count: tab.messages.length };
    });
    expect(state.workspace.status).toBe("active");
    expect(state.count).toBe(2);
    await resume.click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as any).reconnectCalls.filter((command: string) =>
              /^(execute|resume)_(claude|codex)_code$/.test(command),
            ).length,
        ),
      )
      .toBe(1);
  });

  test(`Continue ignores new context for ${provider}`, async ({ page }) => {
    await page.addInitScript(() =>
      performance.setResourceTimingBufferSize(4096),
    );
    await page.goto(url);
    await expect(page.getByTestId("pause-status")).toHaveText("working");
    await reopenProject(page);
    await expect(page.getByTestId("pause-status")).toHaveText("paused");
    const resume = page.getByRole("button", { name: "Continue", exact: true });
    await expect(resume).toBeVisible();
    await page.evaluate(async () => {
      const moduleUrl = performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .find(
          (name) =>
            new URL(name).pathname === "/src/renderer/stores/document-store.ts",
        );
      if (!moduleUrl) throw new Error("Document store module was not loaded");
      const { useDocumentStore } = await import(moduleUrl);
      useDocumentStore.setState({
        pdfSelectionContext: {
          label: "PDF p.1 · “Selected text”",
          filePath: "main.pdf",
          selectedText: "NEW_SELECTION_MUST_NOT_BE_SENT",
        },
      });
      const host = window as any;
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = (command: string, args: any) => {
        if (/^resume_(claude|codex)_code$/.test(command))
          host.continuedPrompt = args.prompt;
        return original(command, args);
      };
    });
    await expect(
      page.getByText("PDF p.1 · “Selected text”", { exact: true }),
    ).toBeVisible();
    await resume.click();
    await expect
      .poll(() => page.evaluate(() => (window as any).continuedPrompt))
      .toContain("Continue");
    expect(
      await page.evaluate(() => (window as any).continuedPrompt),
    ).not.toContain("NEW_SELECTION_MUST_NOT_BE_SENT");
    await expect(
      page.getByText("PDF p.1 · “Selected text”", { exact: true }),
    ).toBeVisible();
  });

  test(
    `${provider} restores a paused conversation after welcome and reload`,
    { tag: provider === "codex" ? ["@core"] : [] },
    async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${url}&persistChatCheckpoints`);
      await expect(page.getByTestId("pause-status")).toHaveText("working");
      await page.getByRole("button", { name: "Back to welcome" }).click();
      await expect(
        page.getByRole("button", { name: "Pausing and saving…" }),
      ).toBeDisabled();
      await expect(page.getByTestId("welcome")).toBeVisible();
      await expect(page.getByTestId("provider-calls")).toContainText(
        `cancel_${provider}_execution`,
      );
      await page.getByRole("button", { name: "Reopen project" }).click();
      await expect(page.getByTestId("pause-status")).toHaveText("paused");
      await expect(
        page.getByRole("button", { name: "Continue", exact: true }),
      ).toBeVisible();
      await page.getByRole("textbox").fill("My next instruction");
      await page.getByRole("button", { name: "Back to welcome" }).click();
      await expect(page.getByTestId("welcome")).toBeVisible();
      await page.reload();
      await expect(page.getByTestId("pause-status")).toHaveText("paused");
      await expect(page.getByRole("textbox")).toHaveValue(
        "My next instruction",
      );
      await expect(
        page.getByText("Review the introduction and improve its clarity.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.locator("#loading-screen")).toHaveCount(0);
      await page.getByRole("textbox").fill("");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page.getByTestId("provider-calls")).toContainText(
        `resume_${provider}_code (native-session)`,
      );
      await expect(page.getByTestId("pause-status")).toHaveText("working");
      expect(errors).toEqual([]);
    },
  );
}
