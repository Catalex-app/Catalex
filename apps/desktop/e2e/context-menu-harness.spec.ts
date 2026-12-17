import { expect, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
});

test("editor menu preserves selection and uses undoable model edits", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Home");
  await page.keyboard.down("Shift");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await editor.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Copy", exact: true }),
  ).toBeEnabled();
  await saveEvidence(page, {
    animations: "disabled",
    path: "test-results/context-menu-editor-light.png",
  });
  await page.getByRole("menuitem", { name: "Cut", exact: true }).click();
  await expect(editor).toHaveText(" beta gamma");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("alpha");
  await editor.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(editor).toHaveText("alpha beta gamma");
  await editor.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Redo", exact: true }).click();
  await expect(editor).toHaveText(" beta gamma");
  await editor.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Select All", exact: true }).click();
  await page.evaluate(() =>
    navigator.clipboard.writeText("replacement\nsecond line"),
  );
  await editor.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Paste", exact: true }).click();
  await expect(editor).toContainText("replacement");
  await editor.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(editor).toHaveText(" beta gamma");
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await editor.click({ button: "right" });
  await saveEvidence(page, {
    animations: "disabled",
    path: "test-results/context-menu-editor-dark.png",
  });
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
});

test("input menus preserve native undo, protect passwords, and respect readonly", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  const input = page.getByRole("textbox", { name: "Text input", exact: true });
  await input.selectText();
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Cut", exact: true }).click();
  await expect(input).toHaveValue("");
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(input).toHaveValue("input selection");
  await input.selectText();
  await page.evaluate(() => navigator.clipboard.writeText("new input"));
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Paste", exact: true }).click();
  await expect(input).toHaveValue("new input");
  await page
    .getByRole("textbox", { name: "Read only", exact: true })
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Paste", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByLabel("Password", { exact: true }).selectText();
  await page.getByLabel("Password", { exact: true }).click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Copy", exact: true }),
  ).toBeDisabled();
});

test("links reuse navigation and existing menus win over the shell fallback", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  const link = page.getByRole("link", { name: "Reference link" });
  await link.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Link", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("https://example.com/reference");
  await link.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open Link", exact: true }).click();
  await expect(page.getByLabel("Opened links")).toHaveText("1");
  await page.getByText("Existing file menu").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename",
    "Move to Trash",
  ]);
  await page.keyboard.press("Escape");
  await page.getByTestId("empty").click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Toggle theme" })
    .click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("Markdown iframe menus copy text and open links while the selection button adds comments", async ({
  page,
}) => {
  await page.goto("/?debug=markdown-preview");
  const preview = page.frameLocator('iframe[title="README.md preview"]');
  const text = preview.locator("strong [data-comment-start]");
  const link = preview.getByRole("link", { name: "a local link" });
  const menuItems = page.getByRole("menuitem");
  await expect(text).toHaveText("GitHub-flavored Markdown");
  const select = async () =>
    text.evaluate((element) => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element.firstChild!);
      const selection = element.ownerDocument.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
  await select();
  await text.click({ button: "right" });
  await expect(menuItems).toHaveText(["Copy"]);
  // Another iframe right-click must not replace the open selection menu.
  const blockedLink = await link.boundingBox();
  await page.mouse.click(blockedLink!.x + 4, blockedLink!.y + 4, {
    button: "right",
  });
  await expect(menuItems).toHaveText(["Copy"]);
  await saveEvidence(page, {
    animations: "disabled",
    path: "test-results/context-menu-markdown.png",
  });
  await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("GitHub-flavored Markdown");
  await select();
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  // With the source editor visible, preview comments open in its inline card.
  const card = page.locator(".cm-inlineCommentCard");
  await card
    .getByPlaceholder("Write a comment...")
    .fill("Selection toolbar comment");
  await card.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect(page.locator(".cm-editor")).toContainText(
    "Selection toolbar comment",
  );
  await link.click({ button: "right" });
  await expect(menuItems).toHaveText(["Open Link", "Copy Link"]);
  const heading = await preview
    .getByRole("heading", {
      name: "Markdown Preview",
      exact: true,
      includeHidden: true,
    })
    .boundingBox();
  await page.mouse.click(heading!.x + 4, heading!.y + 4);
  await expect(page.getByRole("menu")).toHaveCount(0);
  const href = await link.evaluate((anchor: HTMLAnchorElement) => anchor.href);
  await link.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Link", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(href);
  await link.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open Link", exact: true }).click();
  await expect(
    page.frameLocator('iframe[title="notes.md preview"]').getByRole("heading", {
      name: "Linked note",
    }),
  ).toBeVisible();
});

test("PDF right-click menu only copies; selection control adds a source-backed comment", async ({
  page,
}) => {
  await page.goto("/?debug=pdf-comments&formatted");
  await page
    .getByRole("button", { name: "Toggle editor", exact: true })
    .click();
  const line = page
    .locator(".mupdf-text-layer text")
    .filter({ hasText: "Your abstract here." })
    .first();
  await expect(line).toBeVisible();
  const select = async () => {
    await line.evaluate((element) => {
      const node = element.firstChild!;
      const text = node.textContent!;
      window
        .getSelection()!
        .setBaseAndExtent(
          node,
          text.indexOf("Your"),
          node,
          text.indexOf("abstract") + "abstract".length,
        );
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await expect(
      page.getByRole("button", { name: "Comment", exact: true }),
    ).toBeEnabled();
  };
  await select();
  const bounds = await line.boundingBox();
  await page.mouse.click(
    bounds!.x + bounds!.width / 2,
    bounds!.y + bounds!.height / 2,
    { button: "right" },
  );
  await expect(page.getByRole("menuitem")).toHaveText(["Copy"]);
  await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("Your abstract");
  await select();
  await saveEvidence(page, {
    animations: "disabled",
    path: "test-results/pdf-selection-comment-control.png",
  });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const card = page.getByRole("dialog", { name: "PDF comment", exact: true });
  await card
    .getByRole("textbox", { name: "Comment text", exact: true })
    .fill("PDF selection comment");
  await card.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(
          localStorage.getItem(
            "catalex-harness-comments:/tmp/catalex-pdf-comments-harness",
          ) ?? "{}",
        )["chapter.tex"]?.some(
          (comment: { text: string }) =>
            comment.text === "PDF selection comment",
        ),
      ),
    )
    .toBe(true);
});

test("text context menu works inside a modal without dismissing it", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  await page.getByRole("button", { name: "Open dialog", exact: true }).click();
  const input = page.getByRole("textbox", {
    name: "Dialog input",
    exact: true,
  });
  await input.selectText();
  await input.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Cut", exact: true }).click();
  await expect(input).toHaveValue("");
  await expect(page.getByRole("dialog")).toBeVisible();
  await input.click({ button: "right" });
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("Escape dismisses the active popup and restores dialog focus", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  for (const [role, name, slot] of [
    ["button", "Glass popover", "popover-content"],
    ["combobox", "Glass select", "select-content"],
    ["button", "Open dialog", "dialog-content"],
  ] as const) {
    const trigger = page.getByRole(role, { name, exact: true });
    await trigger.click();
    const popup = page.locator(`[data-slot="${slot}"]`);
    await expect(popup).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    if (slot === "dialog-content") await expect(trigger).toBeFocused();
  }
  await page.getByRole("button", { name: "Glass tooltip" }).hover();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Glass popover" }).click();
  await expect(page.locator('[data-slot="popover-content"]')).toHaveCSS(
    "animation-name",
    "none",
  );
});

test("dismissed menus and selection tools release their targets", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  const input = page.getByRole("textbox", { name: "Text input", exact: true });
  await input.click();
  const box = await input.boundingBox();
  if (!box) throw new Error("Missing input");
  const point = { x: Math.floor(box.x + 30), y: Math.floor(box.y + 10) };
  await page.mouse.click(point.x, point.y, { button: "right" });
  const menu = page.locator('[data-slot="context-menu-content"]');
  await expect(menu).toBeVisible();
  const rect = await menu.boundingBox();
  // Opening the menu must not select an action under the pointer.
  expect(rect!.x).toBeGreaterThan(point.x);
  expect(rect!.y).toBeGreaterThan(point.y);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.getByRole("button", { name: "Show selection popup" }).click();
  const toolbar = page.locator("[data-selection-toolbar]");
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole("button", { name: "Copy" }).focus();
  await page.keyboard.press("Escape");
  await expect(toolbar).toHaveCount(0);
  await expect(page.locator("[data-selection-toolbar-exit]")).toHaveCount(0);
});

test("workspace accepts input after a dialog hosting a text menu disappears", async ({
  page,
}) => {
  await page.goto("/?debug=context-menu");
  await page.getByRole("button", { name: "Open dialog" }).click();
  await page.getByLabel("Dialog input").click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();

  // Close the host independently of the menu, as a workspace update can do.
  await page.locator('[data-slot="dialog-close"]').dispatchEvent("click");
  await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0);
  const input = page.getByLabel("Text input", { exact: true });
  await input.click({ timeout: 3000 });
  await page.keyboard.type("restored");
  await expect(input).toHaveValue(/restored/);
  await input.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
});
