import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

test("pending comment controls stay local, preserve typing, and recover after failure @core", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-harness-comments:/tmp/comment-harness",
      JSON.stringify({
        "main.tex": [
          {
            id: "other",
            number: 1,
            from: 2,
            to: 17,
            line: 1,
            text: "Other comment",
          },
        ],
      }),
    );
  });
  await page.goto("/?debug=editor-comments");
  await page.waitForFunction(() => window.__editorCommentsHarness?.ready);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke: (
          command: string,
          args?: Record<string, unknown>,
        ) => Promise<unknown>;
      };
      commentSaveGate: { release: () => void; fail: boolean; started: boolean };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let held = false;
    host.commentSaveGate = { release() {}, fail: false, started: false };
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (!held && command.startsWith("update_project_comment")) {
        held = true;
        host.commentSaveGate.started = true;
        await new Promise<void>((resolve) => {
          host.commentSaveGate.release = resolve;
        });
      }
      if (
        command.startsWith("update_project_comment") &&
        host.commentSaveGate.fail
      )
        throw new Error("Injected save failure");
      return original(command, args);
    };
  });
  expect(
    await page.evaluate(() =>
      window.__editorCommentsHarness?.selectText?.("line 20"),
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const input = page.getByRole("textbox", {
    name: "Comment text",
    exact: true,
  });
  await input.fill("Keep this draft after a failed save");
  await page.getByRole("button", { name: "Save comment", exact: true }).click();
  const saving = page
    .locator(".cm-inlineCommentCard")
    .filter({ hasText: "Keep this draft" });
  const other = page.locator(
    '[data-inline-comment-id="other"].cm-inlineCommentCard',
  );
  await expect(
    saving.getByRole("status", { name: "Saving comment", exact: true }),
  ).toBeVisible();
  await expect(
    saving.getByRole("button", { name: "Delete comment", exact: true }),
  ).toBeDisabled();
  await expect(
    other.getByRole("button", { name: "Edit comment", exact: true }),
  ).toBeEnabled();
  await expect(saving).not.toHaveClass(/cm-inlineCommentCardTransitioning/);
  await saveEvidence(page, {
    path: testInfo.outputPath("saving.png"),
    animations: "disabled",
  });
  // Document editing and anchor mapping continue while the comment request waits.
  const content = page.locator(".cm-editor .cm-content").first();
  await content.focus();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.insertText("Prefix ");
  await expect(content).toContainText("Prefix ");
  await expect(
    other.getByRole("button", { name: "Edit comment", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => {
    const host = window as unknown as {
      commentSaveGate: { release: () => void; fail: boolean };
    };
    host.commentSaveGate.fail = true;
    host.commentSaveGate.release();
  });
  await expect(page.getByText(/Comment changes were not saved/)).toBeVisible();
  await expect(
    saving.getByRole("status", { name: "Saving comment", exact: true }),
  ).toHaveCount(0);
  await expect(
    saving.getByRole("button", { name: "Edit comment", exact: true }),
  ).toBeEnabled();
  await expect(saving).toContainText("Keep this draft after a failed save");
  await page.evaluate(() => {
    (
      window as unknown as { commentSaveGate: { fail: boolean } }
    ).commentSaveGate.fail = false;
  });
  await page.getByRole("button", { name: "Retry saving", exact: true }).click();
  await expect(page.getByText(/Comment changes were not saved/)).toHaveCount(0);
  await saving
    .getByRole("button", { name: "Delete comment", exact: true })
    .click();
  await saving
    .getByRole("button", { name: "Confirm delete comment", exact: true })
    .click();
  await expect(saving).toHaveCount(0);
  await expect(other).toBeVisible();
});

test("deleting and resolving immediately after typing survive autosave", async ({
  page,
}) => {
  await page.goto("/?debug=editor-comments");
  await page.waitForFunction(() => window.__editorCommentsHarness?.ready);

  for (const [action, line] of [
    ["Delete", 20],
    ["Resolve", 22],
  ] as const) {
    const text = `${action} after typing`;
    const row = `Harness line ${line}`;
    const prefix = "New heading\n";
    const readSaved = () =>
      page.evaluate((text) => {
        const files = JSON.parse(
          localStorage.getItem(
            "catalex-harness-comments:/tmp/comment-harness",
          ) ?? "{}",
        ) as Record<
          string,
          { text: string; line: number; to: number; resolved?: boolean }[]
        >;
        return files["main.tex"]?.find((comment) => comment.text === text);
      }, text);

    expect(
      await page.evaluate(
        (row) => window.__editorCommentsHarness?.selectText?.(row),
        row,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await page.getByRole("textbox", { name: "Comment text" }).fill(text);
    await page
      .getByRole("button", { name: "Save comment", exact: true })
      .click();
    await expect.poll(readSaved).toBeDefined();
    const before = await readSaved();
    if (!before) throw new Error("The new comment was not saved");
    expect(
      await page.evaluate(
        ({ above, prefix }) =>
          window.__editorCommentsHarness?.insertTextInRow?.(above, 0, prefix),
        { above: `Harness line ${line - 1}`, prefix },
      ),
    ).toBe(true);
    await expect
      .poll(async () => (await readSaved())?.line)
      .toBe(before.line + 1);
    expect(
      await page.evaluate(
        (row) =>
          window.__editorCommentsHarness?.insertTextInRow?.(row, 8, "++"),
        row,
      ),
    ).toBe(true);
    await expect
      .poll(async () => (await readSaved())?.to)
      .toBe(before.to + prefix.length + 2);

    const card = page
      .locator(".cm-inlineCommentCard")
      .filter({ hasText: text });
    await card
      .getByRole("button", { name: `${action} comment`, exact: true })
      .click();
    await card
      .getByRole("button", {
        name: `Confirm ${action.toLowerCase()} comment`,
        exact: true,
      })
      .click();
    await expect(card).toHaveCount(0);
    await page.waitForTimeout(5000);
    await expect(card).toHaveCount(0);
    if (action === "Delete") expect(await readSaved()).toBeUndefined();
    else expect(await readSaved()).toMatchObject({ resolved: true });
  }
});
