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
  await expect
    .poll(() =>
      page.evaluate(() => {
        const files = JSON.parse(
          localStorage.getItem(
            "catalex-harness-comments:/tmp/comment-harness",
          ) ?? "{}",
        );
        return files["main.tex"]?.map(
          (comment: { text: string }) => comment.text,
        );
      }),
    )
    .toContain("Keep this draft after a failed save");
  await saving
    .getByRole("button", { name: "Delete comment", exact: true })
    .click();
  await saving
    .getByRole("button", { name: "Confirm delete comment", exact: true })
    .click();
  await expect(saving).toHaveCount(0);
  await expect(other).toBeVisible();
});

test("deleting and resolving immediately after typing survive autosave @release", async ({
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
    // Wait for the edited document to reach disk before checking that
    // stale anchors did not resurrect the comment.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = window.__editorCommentsHarness!.getState!();
          return !state.isDirty && state.storedText === state.docText;
        }),
      )
      .toBe(true);
    await expect(card).toHaveCount(0);
    if (action === "Delete") expect(await readSaved()).toBeUndefined();
    else expect(await readSaved()).toMatchObject({ resolved: true });
  }
});

for (const forceCommentFailure of [false, true]) {
  test(`stale comments preserve autosave (forced failure: ${forceCommentFailure})`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.addInitScript(() => {
      localStorage.setItem(
        "catalex-harness-comments:/tmp/comment-harness",
        JSON.stringify({
          "main.tex": [
            {
              id: "stale-resolved",
              number: 1,
              from: 139686,
              to: 139686,
              line: 1772,
              text: "Resolved old note",
              resolved: true,
            },
            {
              id: "stale-agent",
              number: 2,
              from: 138191,
              to: 138352,
              line: 1700,
              text: "Active old note",
              origin: { provider: "codex", sessionId: "test" },
            },
          ],
        }),
      );
    });
    if (forceCommentFailure) {
      await page.route("**/inline-comments.ts*", async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        const modified = body.replace(
          /(function commentsAfterEditorUpdate\([^)]*\)\s*\{)/,
          '$1 throw new Error("Injected comment mapping failure");',
        );
        expect(modified).not.toBe(body);
        await route.fulfill({ response, body: modified });
      });
    }
    await page.goto("/?debug=editor-comments");
    await expect(
      page.getByRole("button", { name: "Show comments: 0 human, 1 agent" }),
    ).toBeVisible();
    const before = await page.evaluate(
      () => window.__editorCommentsHarness!.getState!().contentGeneration,
    );
    await page.evaluate(() =>
      window.__editorCommentsHarness!.insertTextInRow!(
        "Harness line 1",
        0,
        "Recovered edit ",
      ),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__editorCommentsHarness!.getState!().storedText,
        ),
      )
      .toContain("Recovered edit Harness line 1");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__editorCommentsHarness!.getState!().contentGeneration,
        ),
      )
      .toBeGreaterThan(before);
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__editorCommentsHarness!.getState!().isDirty,
        ),
      )
      .toBe(false);
    if (forceCommentFailure) {
      await expect(
        page.getByText(
          "Your edit is preserved, but comment positions could not be updated.",
        ),
      ).toBeVisible();
      await saveEvidence(page, "/tmp/catalex-comment-failure-warning.png");
    }
    expect(
      errors.filter((message) => /out of range|update listener/i.test(message)),
    ).toEqual([]);
  });
}
