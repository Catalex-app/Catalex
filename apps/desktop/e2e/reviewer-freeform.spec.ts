import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import type {
  AgentWorkspaceChange,
  AgentWorkspaceSession,
} from "../src/renderer/lib/agent-workspace";
import type { BrowserHarness } from "../src/renderer/lib/desktop/bridge";

const screenshots = resolve("../../output/worker-reports/490-b");
const sidebarScreenshots = resolve("../../output/worker-reports/491");

for (const theme of ["light", "dark"] as const) {
  test(`Reviewer sidebar shares rows and protects reviewed paths in ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(
      (appearance) => localStorage.setItem("theme", appearance),
      theme,
    );
    await page.goto("/?debug=reviewer-workspace&demo=all&many");
    const sidebar = page.getByRole("complementary", { name: "Review sidebar" });
    const row = (id: string) =>
      sidebar.locator(`[data-sidebar-file-id="${encodeURIComponent(id)}"]`);
    const paper = row("paper.pdf");
    await expect(page.locator("html")).toHaveClass(
      new RegExp(`\\b${theme}\\b`),
    );
    await expect(paper).toBeVisible();
    await page.evaluate(async () => {
      const storePath = "/src/renderer/stores/document-store.ts";
      const { useDocumentStore } = await import(storePath);
      useDocumentStore.setState({ folders: ["drafts", "supplementary"] });
    });
    const navigation = sidebar.getByRole("navigation", {
      name: "Review steps",
    });
    await navigation
      .getByRole("button", { name: "Assessment", exact: true })
      .click();
    const stage = navigation.getByRole("button", {
      name: "Assessment",
      exact: true,
    });
    const expand = navigation.getByRole("button", {
      name: "Collapse Assessment",
    });
    const child = navigation.getByRole("button", {
      name: "Set scales",
      exact: true,
    });
    await expect.poll(async () => (await stage.boundingBox())?.height).toBe(32);
    await expect.poll(async () => (await child.boundingBox())?.height).toBe(32);
    const [parentBox, expandBox, childBox, guideBox] = await Promise.all([
      stage.boundingBox(),
      expand.boundingBox(),
      child.boundingBox(),
      stage.locator("../..").locator("[data-review-tree-guide]").boundingBox(),
    ]);
    expect(expandBox!.y + expandBox!.height / 2).toBe(parentBox!.y + 16);
    expect(guideBox!.y).toBe(childBox!.y + 4);

    await sidebar
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    await expect(
      sidebar.getByRole("switch", { name: "Enable comments" }),
    ).toBeVisible();
    await expect(
      sidebar.getByRole("switch", { name: "Show in preview" }),
    ).toHaveCount(0);
    await page.mouse.move(5, 5);
    await sidebar.screenshot({
      path: resolve(sidebarScreenshots, `reviewer-guided-${theme}.png`),
      animations: "disabled",
    });

    await sidebar.getByRole("tab", { name: "Freeform", exact: true }).click();
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(paper.getByText("Main", { exact: true })).toBeVisible();
    await expect(paper.locator('[data-slot="badge"]')).toHaveCount(0);
    await row("notes.md").click();
    await expect(row("notes.md")).toHaveAttribute("aria-current", "true");
    await expect(paper).toHaveAttribute("aria-current", "true");
    await expect(
      page.locator('[data-reviewer-workspace="writing"] .cm-content'),
    ).toContainText("Supporting notes");
    await page.mouse.move(5, 5);
    await sidebar.screenshot({
      path: resolve(sidebarScreenshots, `reviewer-freeform-${theme}.png`),
      animations: "disabled",
    });

    if (theme === "dark") return;
    const menu = page.getByRole("menu");
    await row("notes.md").click({ button: "right" });
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeEnabled();
    await menu.screenshot({
      path: resolve(sidebarScreenshots, "reviewer-menu-normal.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    const folder = sidebar.locator('[data-sidebar-folder-id="supplementary"]');
    for (const [item, name] of [
      [paper, "reviewed"],
      [folder, "ancestor"],
    ] as const) {
      await item.click({ button: "right" });
      const rename = menu.getByRole("menuitem", { name: "Rename" });
      const trash = menu.getByRole("menuitem", { name: "Move to Trash" });
      await expect(rename).toBeDisabled();
      await expect(trash).toBeDisabled();
      await expect(trash).toHaveAttribute("aria-description", "Under review");
      await rename.locator("..").hover();
      await expect(
        page.getByRole("tooltip", { name: "Under review" }),
      ).toBeVisible();
      await menu.screenshot({
        path: resolve(sidebarScreenshots, `reviewer-menu-${name}.png`),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      const box = (await item.boundingBox())!;
      const target = (await sidebar
        .locator('[data-sidebar-folder-id="drafts"]')
        .boundingBox())!;
      await page.mouse.move(box.x + 60, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + 60, target.y + target.height / 2, {
        steps: 12,
      });
      await page.mouse.up();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(item).toBeVisible();
      await expect(
        sidebar.locator('[data-sidebar-folder-id="drafts"]'),
      ).toHaveAttribute("aria-expanded", "false");
    }
    await folder.click();
    await expect(
      row(
        "supplementary/extra_ablations_router_sparsity_sweep_and_seed_variance_v1.pdf",
      ).getByText("2", { exact: true }),
    ).toBeVisible();
  });
}

test("Freeform uses Author permissions, reviews draft files in their slots, and sends review notices once", async ({
  page,
}) => {
  await page.goto("/?debug=reviewer-workspace");
  const mode = (name: string) => page.getByRole("tab", { name, exact: true });
  await expect(mode("Guided")).toBeVisible();
  const permission = page.getByRole("button", {
    name: "Permission",
    exact: true,
  });
  await expect(permission).toHaveCount(0);
  await mode("Freeform").click();
  await page.locator('[data-sidebar-file-id="notes.md"]').click();
  await permission.click();
  const writing = page.getByRole("group", { name: "Writing permission" });
  await expect(
    writing.getByRole("button", { name: "Need approval" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({
    path: resolve(screenshots, "freeform-permissions.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");

  const source = "/tmp/reviewer-workspace-harness";
  await page.evaluate(async (source) => {
    const load = (name: string) => import(`/src/renderer/${name}.ts`);
    const { useAgentChatStore } = await load("stores/agent-chat-store");
    const { useProposedChangesStore } = await load(
      "stores/proposed-changes-store",
    );
    const { emit } = await load("lib/desktop/event");
    const { useSettingsStore } = await load("stores/settings-store");
    useSettingsStore.getState().setProviderEnabled("claude", true);
    useAgentChatStore.getState().setProvider("claude");
    useProposedChangesStore.getState().activateProject(source, "reviewer");
    const bridge = (window as Window & { __TAURI_INTERNALS__: BrowserHarness })
      .__TAURI_INTERNALS__;
    const fallback = bridge.invoke;
    const originals = new Map([
      ["notes.md", "# Original notes\n"],
      ["appendix.md", "# Original appendix\n"],
      ["paper.pdf", "original PDF"],
    ]);
    const reports: { prompt: string; permission: string; mode: string }[] = [];
    let reviewed: [string, string][] = [["paper.pdf", "one"]];
    let draft: AgentWorkspaceSession;
    let changes: AgentWorkspaceChange[] = [];
    let target = "";
    let fail = false;
    let next = 0;
    bridge.invoke = async (command, input, options) => {
      const { path, ...args } = (input ?? {}) as Record<string, any>;
      if (command === "reviewer_freeform_fingerprints") return reviewed;
      if (command === "prepare_agent_workspace") {
        const id = `draft-${++next}`;
        draft = {
          version: 2,
          sessionId: id,
          projectRole: "reviewer",
          projectRoot: source,
          tabId: args.tabId,
          mode: args.mode,
          status: "active",
          candidateRoot: `/tmp/${id}/candidate`,
          createdAt: next,
          updatedAt: next,
          warnings: [],
        };
        changes = target
          ? [
              {
                id: `${id}-change`,
                kind: "modified",
                filePath: target,
                oldFilePath: target,
                newFilePath: target,
                sourceAbsolutePath: `${source}/${target}`,
                candidateAbsolutePath: `${draft.candidateRoot}/${target}`,
                oldContent: target.endsWith(".pdf")
                  ? null
                  : originals.get(target)!,
                newContent: target.endsWith(".pdf")
                  ? null
                  : "# Proposed appendix\n",
                binary: target.endsWith(".pdf"),
                sourceChanged: false,
              },
            ]
          : [];
        return draft;
      }
      if (/^(execute|resume)_claude_code$/.test(command)) {
        reports.push({
          prompt: args.prompt,
          permission: args.permission,
          mode: draft.mode,
        });
        if (fail) throw new Error("Simulated send failure");
        useAgentChatStore
          .getState()
          ._setSessionId(args.tabId, "claude-review-thread");
        setTimeout(
          () =>
            void emit("claude-complete", { tab_id: args.tabId, success: true }),
          25,
        );
        return null;
      }
      if (command === "resume_agent_workspace") return draft;
      if (command === "reconcile_agent_workspace") {
        draft = { ...draft, status: "review" };
        return { session: draft, changes };
      }
      if (command === "preview_agent_workspace")
        return {
          session: draft,
          changes,
          conflicts: [],
          sourceRevision: "source",
          protectedPaths: reviewed.map(([file]) => file),
          currentContents: {},
          mergedContents: {},
        };
      if (command === "apply_agent_workspace") {
        const accepted = args.decisions.some(
          (decision: { accept: boolean }) => decision.accept,
        );
        if (accepted)
          originals.set(target, changes[0]?.newContent ?? "proposed PDF");
        changes = [];
        return {
          applied: true,
          changedPaths: accepted ? [target] : [],
          conflicts: [],
        };
      }
      if (command === "discard_agent_workspace" || command === "history_init")
        return null;
      if (
        command === "plugin:fs|read_dir" &&
        (path === source || path === draft?.candidateRoot)
      )
        return [...originals.keys()].map((name) => ({
          name,
          isFile: true,
          isDirectory: false,
          isSymlink: false,
        }));
      if (
        command === "plugin:fs|read_text_file" &&
        (path?.startsWith(source) || path?.startsWith(draft?.candidateRoot))
      )
        return originals.get(path.split("/").at(-1));
      return fallback(command, input, options);
    };
    Object.assign(window, {
      draftTest: {
        reports,
        status: () =>
          useAgentChatStore.getState().tabs.map((tab: any) => ({
            provider: tab.provider,
            error: tab.error,
            streaming: tab.isStreaming,
            settling: tab.isSettling,
          })),
        originals: () => Object.fromEntries(originals),
        send: async (
          file: string,
          fingerprint: string,
          failSend: boolean,
          extra?: string,
        ) => {
          target = file;
          fail = failSend;
          reviewed = extra
            ? [
                ["paper.pdf", fingerprint],
                [extra, "same"],
              ]
            : [["paper.pdf", fingerprint]];
          await useAgentChatStore.getState().sendPrompt("Check the draft");
        },
        idle: () =>
          !useProposedChangesStore.getState().workspaceReview?.isApplying &&
          !useAgentChatStore
            .getState()
            .tabs.some(
              (tab: { isStreaming: boolean; isSettling: boolean }) =>
                tab.isStreaming || tab.isSettling,
            ),
      },
    });
  }, source);
  await permission.press("Enter");
  await page
    .getByRole("group", { name: "Agent permission" })
    .getByRole("button", { name: "Ask for approval" })
    .press("Enter");
  await page.keyboard.press("Escape");
  const send = async (
    file: string,
    fingerprint: string,
    failSend = false,
    extra?: string,
  ) => {
    const count = await page.evaluate(
      () => (window as any).draftTest.reports.length,
    );
    await page.evaluate(
      ({ file, fingerprint, failSend, extra }) =>
        (window as any).draftTest.send(file, fingerprint, failSend, extra),
      { file, fingerprint, failSend, extra },
    );
    await expect
      .poll(() => page.evaluate(() => (window as any).draftTest.reports.length))
      .toBe(count + 1);
    await expect
      .poll(() => page.evaluate(() => (window as any).draftTest.idle()))
      .toBe(true)
      .catch(async (error) => {
        console.log(
          await page.evaluate(() => (window as any).draftTest.status()),
        );
        throw error;
      });
  };
  const reports = () => page.evaluate(() => (window as any).draftTest.reports);
  const contents = () =>
    page.evaluate(() => (window as any).draftTest.originals());
  const openDraft = () =>
    page.getByRole("button", { name: /Review draft/ }).press("Enter");
  const write = page.locator('[data-reviewer-workspace="writing"]');
  const read = page.locator('[data-panel-id="reviewer-file"]');

  await send("appendix.md", "one");
  expect((await reports())[0]).toMatchObject({
    mode: "ask",
    permission: "default",
    prompt: expect.stringContaining(
      "[Files under review]\nThese files are the material being reviewed. Do not change them.\n- paper.pdf",
    ),
  });
  await openDraft();
  await expect(write.locator(".cm-content").first()).toContainText(
    "Proposed appendix",
  );
  await page.screenshot({
    path: resolve(screenshots, "write-slot-proposal.png"),
    animations: "disabled",
  });
  await write.getByRole("button", { name: /Accept all/i }).click();
  await expect
    .poll(async () => (await contents())["appendix.md"])
    .toBe("# Proposed appendix\n");

  await expect(page.getByRole("button", { name: /Review draft/ })).toHaveCount(
    0,
  );
  await send("", "one");
  expect((await reports()).at(-1).prompt).not.toContain("[Files under review");
  await send("", "two", true);
  expect((await reports()).at(-1).prompt).toContain(
    "[Files under review changed]",
  );
  await send("", "two");
  expect((await reports()).at(-1).prompt).toContain(
    "[Files under review changed]",
  );
  await send("", "two", false, "supplement.pdf");
  expect((await reports()).at(-1).prompt).toContain("Added: supplement.pdf");
  await send("", "two", false, "supplement.pdf");
  expect((await reports()).at(-1).prompt).not.toContain("[Files under review");

  await permission.click();
  await writing.getByRole("button", { name: "Auto-apply" }).click();
  await page.keyboard.press("Escape");
  await send("paper.pdf", "two", false, "supplement.pdf");
  expect((await reports()).at(-1).mode).toBe("edit");
  await openDraft();
  await expect(
    read.getByRole("button", { name: "Accept", exact: true }),
  ).toBeVisible();
  expect((await contents())["paper.pdf"]).toBe("original PDF");
  await page.screenshot({
    path: resolve(screenshots, "read-slot-pdf-decision.png"),
    animations: "disabled",
  });
  await read.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(page.getByRole("button", { name: /Review draft/ })).toHaveCount(
    0,
  );
  expect((await contents())["paper.pdf"]).toBe("original PDF");

  await send("notes.md", "two", false, "supplement.pdf");
  expect((await contents())["notes.md"]).toBe("# Proposed appendix\n");
  await expect(page.getByRole("button", { name: /Review draft/ })).toHaveCount(
    0,
  );
});
