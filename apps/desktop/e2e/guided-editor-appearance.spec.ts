import { expect, test, type Locator, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

async function editorSurface(scope: Locator) {
  const editor = scope.locator(".cm-editor");
  await expect(editor.locator(".cm-lineNumbers")).toBeVisible();
  await expect(
    editor
      .locator(".cm-lineNumbers .cm-gutterElement")
      .filter({ hasText: /^1$/ }),
  ).toBeVisible();
  await expect(scope.locator("[data-editor-minimap]")).toBeVisible();
  return editor;
}

function styles(editor: Locator) {
  return editor.evaluate((root) => {
    const surface = getComputedStyle(root);
    const panel = getComputedStyle(
      root.closest("[data-workspace-panel-screen]")!,
    );
    const text = getComputedStyle(root.querySelector(".cm-content")!);
    const gutter = getComputedStyle(root.querySelector(".cm-gutters")!);
    const lineNumber = getComputedStyle(
      root.querySelector(".cm-lineNumbers .cm-gutterElement")!,
    );
    const activeLine = getComputedStyle(root.querySelector(".cm-activeLine")!);
    const scrollbar = getComputedStyle(root.querySelector(".cm-scroller")!);
    const minimap = getComputedStyle(
      root
        .closest("[data-workspace-panel-screen]")!
        .querySelector("[data-editor-minimap]")!,
    );
    return {
      background: surface.backgroundColor,
      panelBackground: panel.backgroundColor,
      fontFamily: text.fontFamily,
      fontSize: text.fontSize,
      // CodeMirror sets the bottom padding from the height of each scroller.
      contentPadding: [text.paddingTop, text.paddingLeft, text.paddingRight],
      gutterBackground: gutter.backgroundColor,
      gutterBorder: gutter.borderRight,
      lineNumberPadding: lineNumber.padding,
      activeLineBackground: activeLine.backgroundColor,
      scrollbarWidth: scrollbar.scrollbarWidth,
      minimapBackground: minimap.backgroundColor,
    };
  });
}

function dividerStyle(element: Element) {
  const style = getComputedStyle(element);
  return {
    width: style.borderBottomWidth,
    style: style.borderBottomStyle,
    color: style.borderBottomColor,
    image: style.borderImageSource,
    slice: style.borderImageSlice,
    inset: style.getPropertyValue("--workspace-separator-inset").trim(),
  };
}

async function headerStyles(scope: Locator) {
  const header = scope.getByTestId("markdown-editor-toolbar");
  const panelActions = header.locator("[data-panel-expand-control]");
  await expect(panelActions).toBeVisible();
  const [divider, headerBox, actionsBox] = await Promise.all([
    header.evaluate(dividerStyle),
    header.boundingBox(),
    panelActions.boundingBox(),
  ]);
  return {
    divider,
    height: headerBox!.height,
    panelActionsHeight: actionsBox!.height,
  };
}

async function compareHeader(
  scope: Locator,
  editor: Locator,
  expected: Awaited<ReturnType<typeof headerStyles>>,
) {
  const content = editor.locator(".cm-content");
  await expect(editor.locator("../..")).toHaveCSS("overflow-y", "hidden");
  await content.focus();
  await expect(editor).toHaveClass(/cm-focused/);
  expect(await headerStyles(scope)).toEqual(expected);
  await content.evaluate((node: HTMLElement) => node.blur());
  await expect(editor).not.toHaveClass(/cm-focused/);
  expect(await headerStyles(scope)).toEqual(expected);
}

function gutterSpacing(editor: Locator) {
  return editor.evaluate((element) => {
    const numbers = element.querySelector(".cm-lineNumbers")!;
    const content = element.querySelector(".cm-content")!;
    const lint = element.querySelector(".cm-gutter-lint");
    return {
      gap:
        content.getBoundingClientRect().left +
        parseFloat(getComputedStyle(content).paddingLeft) -
        numbers.getBoundingClientRect().right,
      lintWidth: lint?.getBoundingClientRect().width ?? 0,
    };
  });
}

async function acceptanceRow(scope: Locator) {
  const header = scope.getByTestId("markdown-editor-toolbar");
  const bar = scope.locator("[data-proposed-changes-panel]");
  await expect(bar.getByText("Review draft", { exact: true })).toBeVisible();
  const [panelTop, headerBox, barBox, titleX] = await Promise.all([
    scope.evaluate(
      (element) =>
        element.getBoundingClientRect().top +
        parseFloat(getComputedStyle(element).borderTopWidth),
    ),
    header.boundingBox(),
    bar.boundingBox(),
    bar
      .getByText("Review draft", { exact: true })
      .evaluate((element) => element.getBoundingClientRect().left),
  ]);
  expect(headerBox!.y).toBeCloseTo(panelTop, 0);
  expect(barBox!.y).toBeCloseTo(headerBox!.y + headerBox!.height, 0);
  const buttons = await Promise.all(
    ["Reject All", "Accept All"].map(async (name) => {
      const button = bar.getByRole("button", { name, exact: true });
      await expect(button).toBeEnabled();
      return (await button.boundingBox())!.height;
    }),
  );
  return {
    height: barBox!.height,
    headerHeight: headerBox!.height,
    titleInset: titleX - barBox!.x,
    buttons,
    divider: await bar.evaluate(dividerStyle),
  };
}

function formattingControl(scope: Locator) {
  return scope.getByTestId("markdown-editor-toolbar").getByRole("button", {
    name: /^(Heading style|Formatting options)$/,
  });
}

async function openEditorFind(scope: Locator, query: string) {
  await scope
    .getByTestId("markdown-editor-toolbar")
    .getByRole("button", { name: "Find", exact: true })
    .click();
  const bar = scope.getByTestId("editor-search-panel");
  const input = bar.getByRole("textbox", { name: "Search", exact: true });
  await expect(input).toBeFocused();
  await input.fill(query);
  await expect(bar.getByRole("button", { name: "Find Next" })).toBeEnabled();
  return bar;
}

async function findBarMetrics(scope: Locator, afterProposal = false) {
  const previousRow = afterProposal
    ? scope.locator("[data-proposed-changes-panel]")
    : scope.getByTestId("markdown-editor-toolbar");
  const bar = scope.getByTestId("editor-search-panel");
  const scroller = scope.locator(".cm-scroller");
  await expect
    .poll(async () => {
      const [findBox, rowBox, scrollBox] = await Promise.all([
        bar.boundingBox(),
        previousRow.boundingBox(),
        scroller.boundingBox(),
      ]);
      return [
        findBox!.y - rowBox!.y - rowBox!.height,
        scrollBox!.y - findBox!.y - findBox!.height,
      ].map((gap) => Math.round(gap));
    })
    .toEqual([0, 0]);
  return (await bar.boundingBox())!.height;
}

async function setScheme(page: Page, scheme: "default" | "ocean") {
  await page.evaluate(async (scheme) => {
    const settingsModule = "/src/renderer/stores/settings-store.ts";
    const { useSettingsStore } = await import(settingsModule);
    useSettingsStore.getState().setEditorColorScheme(scheme);
  }, scheme);
}

function linkColor(editor: Locator) {
  return editor
    .locator(".cm-content span")
    .filter({ hasText: /^notes\.md$/ })
    .evaluate((link) => getComputedStyle(link).color);
}

for (const theme of ["modern", "classic"]) {
  for (const appearance of ["light", "dark"]) {
    test(`Guided and Author share the ${theme} ${appearance} editor surface`, async ({
      context,
      page,
    }) => {
      test.setTimeout(90_000);
      await context.addInitScript(
        ({ theme, appearance }) => {
          localStorage.setItem("theme", appearance);
          if (!localStorage.getItem("catalex-settings")) {
            localStorage.setItem(
              "catalex-settings",
              JSON.stringify({
                state: {
                  modeThemes: { duet: theme, artisan: theme },
                  editorFontSize: 16,
                  showEditorMinimap: true,
                },
              }),
            );
          }
        },
        { theme, appearance },
      );

      const capture = async (target: Page, name: string) => {
        await target.mouse.move(5, 5);
        await target.screenshot({
          path: fileURLToPath(
            new URL(
              `../../../output/worker-reports/489/${theme}-${appearance}-${name}.png`,
              import.meta.url,
            ),
          ),
          animations: "disabled",
        });
      };
      const expectTheme = async (target: Page) => {
        await expect(target.locator("html")).toHaveAttribute(
          "data-ui-theme",
          theme,
        );
        await expect(target.locator("html")).toHaveClass(
          new RegExp(appearance),
        );
      };

      const author = await context.newPage();
      await author.setViewportSize({ width: 1440, height: 900 });
      await author.goto("/?debug=markdown-workspace");
      await expectTheme(author);
      const authorScope = author
        .locator("[data-workspace-panel-screen]")
        .filter({
          has: author.locator(".cm-editor"),
        });
      const authorEditor = await editorSurface(authorScope);
      const defaultAuthorColor = await linkColor(authorEditor);
      await setScheme(author, "ocean");
      await expect
        .poll(() => linkColor(authorEditor))
        .not.toBe(defaultAuthorColor);
      const authorColor = await linkColor(authorEditor);
      const authorStyles = await styles(authorEditor);
      expect(authorStyles.fontSize).toBe("16px");
      const authorHeader = await headerStyles(authorScope);
      await compareHeader(authorScope, authorEditor, authorHeader);
      const authorGutter = await gutterSpacing(authorEditor);
      expect(authorGutter.lintWidth).toBeGreaterThan(0);
      await capture(author, "author");
      await openEditorFind(authorScope, "Markdown");
      const authorFindHeight = await findBarMetrics(authorScope);
      await capture(author, "author-find");

      await author.goto("/?debug=agent-file-review&textReview");
      await expectTheme(author);
      const authorReview = author
        .locator("[data-workspace-panel-screen]")
        .filter({
          has: author.getByTestId("markdown-editor-toolbar"),
        });
      const authorRow = await acceptanceRow(authorReview);
      await expect(formattingControl(authorReview)).toBeEnabled();
      await capture(author, "author-review");
      await author.evaluate(async () => {
        const documents = "/src/renderer/stores/document-store.ts";
        const { useDocumentStore } = await import(documents);
        useDocumentStore.getState().setAgentWorkspaceReadOnly(true);
      });
      await expect(formattingControl(authorReview)).toBeDisabled();

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/?debug=reviewer-workspace&demo=all");
      await expectTheme(page);
      const step = page.getByRole("navigation", { name: "Review steps" });
      const editorCard = page.locator('[data-review-card="editor"]');
      const stage = editorCard.getByRole("textbox", { name: "Review point" });
      await stage.fill(
        [
          "# Summary",
          "",
          "The paper evaluates a document analysis method across several datasets.",
          "The results suggest better accuracy with modest computational cost.",
          "See the [supporting notes](notes.md) for the experimental details.",
        ].join("\n"),
      );
      const guidedEditor = await editorSurface(editorCard);
      const compare = (target: Locator) =>
        expect.poll(() => styles(target)).toEqual(authorStyles);
      await compare(guidedEditor);
      await compareHeader(editorCard, guidedEditor, authorHeader);
      const guidedGutter = await gutterSpacing(guidedEditor);
      expect(guidedGutter.lintWidth).toBe(0);
      expect(authorGutter.gap - guidedGutter.gap).toBeCloseTo(
        authorGutter.lintWidth,
        1,
      );
      await setScheme(page, "default");
      await expect.poll(() => linkColor(guidedEditor)).toBe(defaultAuthorColor);
      await setScheme(page, "ocean");
      await expect.poll(() => linkColor(guidedEditor)).toBe(authorColor);
      await expect(
        page
          .getByTestId("pdf-scroll-container")
          .locator("canvas[data-pdf-rendered-scale]")
          .first(),
      ).toBeVisible();

      const minimap = editorCard.locator("[data-editor-minimap]");
      const drawer = editorCard.locator("[data-chat-drawer-panel]");
      await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "mini");
      await drawer.getByRole("button", { name: "Toggle drawer" }).click();
      await expect(drawer).toHaveAttribute("data-chat-drawer-mode", "half");
      await expect(async () => {
        const [map, chat, card, scroll] = await Promise.all([
          minimap.boundingBox(),
          drawer.boundingBox(),
          editorCard.boundingBox(),
          guidedEditor.locator(".cm-scroller").boundingBox(),
        ]);
        expect(map!.y + map!.height).toBeLessThan(chat!.y);
        expect(chat!.y + chat!.height).toBeLessThan(card!.y + card!.height);
        expect(chat!.x + chat!.width).toBeLessThan(card!.x + card!.width);
        expect(chat!.y + chat!.height).toBeLessThan(scroll!.y + scroll!.height);
      }).toPass();
      await capture(page, "guided-text-drawer");
      const guidedFind = await openEditorFind(editorCard, "the");
      expect(await findBarMetrics(editorCard)).toBeCloseTo(authorFindHeight, 2);
      expect(
        (await guidedFind.boundingBox())!.y + authorFindHeight,
      ).toBeLessThan((await minimap.boundingBox())!.y);
      expect(
        (await minimap.boundingBox())!.y +
          (await minimap.boundingBox())!.height,
      ).toBeLessThan((await drawer.boundingBox())!.y);
      await capture(page, "guided-find");

      await step.getByRole("button", { name: /^Assessment/ }).click();
      await page.getByRole("button", { name: "Apply scales" }).click();
      const assessment = page.locator('[data-reviewer-workspace="discussion"]');
      const rationale = assessment.locator('[data-review-card="rationale"]');
      const rationaleEditor = await editorSurface(rationale);
      await compare(rationaleEditor);
      await compareHeader(rationale, rationaleEditor, authorHeader);
      expect((await rationale.boundingBox())!.height).toBeLessThan(
        (await assessment.boundingBox())!.height,
      );
      await capture(page, "guided-assessment");
      await openEditorFind(rationale, "evaluation");
      expect(await findBarMetrics(rationale)).toBeCloseTo(authorFindHeight, 2);

      await step.getByRole("button", { name: /^Review$/ }).click();
      const output = page.locator('[data-review-card="output"]');
      const outputEditor = await editorSurface(output);
      await compare(outputEditor);
      await compareHeader(output, outputEditor, authorHeader);
      await capture(page, "guided-output");
      await openEditorFind(output, "evaluation");
      expect(await findBarMetrics(output)).toBeCloseTo(authorFindHeight, 2);

      await step.getByRole("button", { name: /^Weak Points/ }).click();
      await expect(
        editorCard.getByRole("button", { name: "Accept All" }),
      ).toBeVisible();
      await expect(
        editorCard.getByRole("button", { name: "Reject All" }),
      ).toBeVisible();
      const diff = await editorSurface(editorCard);
      expect(await acceptanceRow(editorCard)).toEqual(authorRow);
      await expect(formattingControl(editorCard)).toBeDisabled();
      await expect(
        editorCard.getByRole("button", { name: "Mark done" }),
      ).toHaveCount(0);
      await expect(page.locator("[data-review-stage-status]")).toHaveText(
        "In progress",
      );
      await expect(diff.locator(".cm-content")).toHaveAttribute(
        "contenteditable",
        "false",
      );
      await expect(diff.locator(".cm-changeGutter")).toHaveCSS("order", "-1");
      await expect(diff.locator(".cm-selectionLayer").first()).toBeAttached();
      await capture(page, "guided-diff");
      const proposalFind = await openEditorFind(editorCard, "paper");
      expect(await findBarMetrics(editorCard, true)).toBeCloseTo(
        authorFindHeight,
        2,
      );
      await expect(
        proposalFind.getByRole("button", { name: "Toggle Replace" }),
      ).toHaveCount(0);

      await page.getByRole("tab", { name: "Freeform", exact: true }).click();
      await page.locator('[data-sidebar-file-id="notes.md"]').click();
      for (const mode of ["Review", "Split"]) {
        await page
          .getByRole("tablist", { name: "Workspace view mode" })
          .getByRole("tab", { name: mode, exact: true })
          .click();
        const freeformScope = page.locator(
          '[data-reviewer-workspace="writing"]',
        );
        const freeformEditor = await editorSurface(freeformScope);
        await expect(freeformEditor.locator(".cm-content")).toHaveAttribute(
          "contenteditable",
          "true",
        );
        await compare(freeformEditor);
      }
    });
  }
}
