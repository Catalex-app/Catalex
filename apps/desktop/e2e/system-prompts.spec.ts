import { expect, test, type Page } from "@playwright/test";
import { saveEvidence } from "./evidence";

const editor = (page: Page) =>
  page.locator(".cm-content[contenteditable=true]").first();

async function promptsSection(page: Page) {
  await page.goto("/?onboarding-demo&project");
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  const section = page.locator('[data-sidebar-section="system-prompts"]');
  const toggle = section.getByRole("button", {
    name: "System Prompts",
    exact: true,
  });
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  return section;
}

test("instruction rows follow enabled providers without Global controls", async ({
  page,
}) => {
  const section = await promptsSection(page);
  // Keep a handle so provider changes run synchronously in Chromium.
  const settings = await page.evaluateHandle(
    () => import("/src/renderer/stores/settings-store.ts"),
  );
  for (const providers of [
    { claude: true, codex: false, pi: false },
    { claude: false, codex: true, pi: false },
    { claude: false, codex: false, pi: true },
    { claude: true, codex: true, pi: true },
    { claude: false, codex: false, pi: false },
  ]) {
    await settings.evaluate(({ useSettingsStore }, enabledProviders) => {
      useSettingsStore.setState({ enabledProviders });
    }, providers);
    await expect(
      section.getByRole("button", { name: "Create AGENTS.md", exact: true }),
    ).toHaveCount(providers.codex || providers.pi ? 1 : 0);
    await expect(
      section.getByRole("button", { name: "Create CLAUDE.md", exact: true }),
    ).toHaveCount(providers.claude ? 1 : 0);
    await expect(section.getByRole("switch")).toHaveCount(0);
    if (providers.claude && providers.codex && providers.pi) {
      await expect(
        section.getByRole("button", { name: "Create AGENTS.md", exact: true }),
      ).toBeVisible();
      await expect(
        section.getByRole("button", { name: "Create CLAUDE.md", exact: true }),
      ).toBeVisible();
      await page.waitForTimeout(250); // Capture after the section expansion settles.
      await saveEvidence(
        page,
        test.info().outputPath("system-prompts-create.png"),
      );
    }
  }
  await expect(section.locator("[data-sidebar-header-actions]")).toHaveCount(0);
  await expect(section.getByText("Global", { exact: true })).toHaveCount(0);
  await expect(
    section.getByRole("button", { name: "Edit Global prompt", exact: true }),
  ).toHaveCount(0);
});

test("Create and Edit open root instruction files in the ordinary Markdown editor @core", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const section = await promptsSection(page);
  for (const fileName of ["AGENTS.md", "CLAUDE.md"]) {
    await section
      .getByRole("button", { name: `Create ${fileName}`, exact: true })
      .click();
    await expect(
      section.getByRole("button", { name: `Create ${fileName}`, exact: true }),
    ).toHaveCount(0);
    await expect(
      section.getByRole("button", { name: `Edit ${fileName}`, exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('[data-editor-file-tab][data-active="true"]'),
    ).toContainText(fileName);
    await expect(page.getByTestId("markdown-editor-toolbar")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Reset", exact: true }),
    ).toHaveCount(0);
    await editor(page).fill(
      `# ${fileName}\n\nKeep these project instructions.`,
    );
    await editor(page).press("ControlOrMeta+s");
    await expect(
      page.frameLocator(`iframe[title="${fileName} preview"]`).locator("body"),
    ).toContainText("Keep these project instructions.");
    await section
      .getByRole("button", { name: `Edit ${fileName}`, exact: true })
      .click();
    await expect(editor(page)).toContainText(
      "Keep these project instructions.",
    );
    await expect(
      page.getByRole("button", { name: "Reset", exact: true }),
    ).toHaveCount(0);
  }
  const fileTree = page.locator('[data-sidebar-section="files"]');
  await fileTree.getByText("AGENTS.md", { exact: true }).click();
  await expect(
    page.locator('[data-editor-file-tab][data-active="true"]'),
  ).toContainText("AGENTS.md");
  await expect(editor(page)).toContainText("Keep these project instructions.");
  await expect(section.getByRole("switch")).toHaveCount(0);
  await saveEvidence(
    page,
    test.info().outputPath("system-prompts-instruction-files.png"),
  );
  expect(errors).toEqual([]);
});

test("Global instructions require Edit and Save, preserve drafts, and synchronize saved changes", async ({
  page,
  context,
}) => {
  const openSettings = async (target: Page) => {
    await target.goto("/?debug=markdown-settings&section=agent");
    await expect(target.getByLabel("Global agent instructions")).toBeVisible();
  };
  await openSettings(page);
  const instructions = page.getByLabel("Global agent instructions");
  const section = page
    .locator('[data-settings-row-id="agent-global-instructions"]')
    .locator("../..");
  await expect(
    section.getByText("Global Instructions", { exact: true }),
  ).toBeVisible();
  const help = section.getByRole("button", {
    name: "About global instructions",
    exact: true,
  });
  await help.hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Added after the app instructions.",
  );
  const headingBounds = await section
    .getByText("Global Instructions", { exact: true })
    .boundingBox();
  const helpBounds = await help.boundingBox();
  expect(
    helpBounds!.x - headingBounds!.x - headingBounds!.width,
  ).toBeGreaterThanOrEqual(0);
  expect(
    helpBounds!.x - headingBounds!.x - headingBounds!.width,
  ).toBeLessThanOrEqual(8);
  await saveEvidence(
    page,
    test.info().outputPath("global-instructions-help.png"),
  );
  await instructions.hover();
  await expect(instructions).toHaveJSProperty("readOnly", true);
  await expect(instructions).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(
    await instructions.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--tw-shadow").trim(),
    ),
  ).toBe("0 0 #0000");
  await expect(section.getByText("Global", { exact: true })).toHaveCount(0);
  await expect(
    section.getByRole("button", { name: "Reset", exact: true }),
  ).toHaveCount(0);
  const rowBounds = await page
    .locator('[data-settings-row-id="agent-global-instructions"]')
    .boundingBox();
  const boxBounds = await instructions.boundingBox();
  expect(boxBounds!.width).toBeCloseTo(rowBounds!.width, 0);
  // The default is empty and is never saved, so it follows the app.
  const initial = await instructions.inputValue();
  expect(initial).toBe("");
  const saved = () =>
    page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("catalex-settings") ?? "{}").state
          .globalAgentPrompt,
    );
  const other = await context.newPage();
  await openSettings(other);
  await page
    .getByRole("button", { name: "Edit global instructions", exact: true })
    .click();
  await expect(instructions).toHaveJSProperty("readOnly", false);
  // Keyboard focus uses the app's shared inset line, without the old 3px halo.
  await page.keyboard.press("Shift+Tab");
  const saveButton = page.getByRole("button", {
    name: "Save global instructions",
    exact: true,
  });
  await expect(saveButton).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(instructions).toBeFocused();
  await expect(instructions).toHaveCSS("outline-style", "solid");
  await expect(instructions).toHaveCSS("outline-offset", "-3px");
  expect(
    await instructions.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--tw-ring-shadow").trim(),
    ),
  ).toBe("0 0 #0000");
  await instructions.fill("Unsaved instructions in the first window.");
  expect(await saved()).toBeUndefined();
  await expect(other.getByLabel("Global agent instructions")).toHaveValue(
    initial,
  );
  await saveEvidence(
    page,
    test.info().outputPath("global-instructions-edit.png"),
  );

  await other
    .getByRole("button", { name: "Edit global instructions", exact: true })
    .click();
  await other
    .getByLabel("Global agent instructions")
    .fill("Saved by the second window.");
  await other
    .getByRole("button", { name: "Save global instructions", exact: true })
    .click();
  await expect.poll(saved).toBe("Saved by the second window.");
  await expect(instructions).toHaveValue(
    "Unsaved instructions in the first window.",
  );
  await page
    .getByRole("button", { name: "Save global instructions", exact: true })
    .click();
  await expect(instructions).toHaveJSProperty("readOnly", true);
  await expect(other.getByLabel("Global agent instructions")).toHaveValue(
    "Unsaved instructions in the first window.",
  );

  await page
    .getByRole("button", { name: "Edit global instructions", exact: true })
    .click();
  await section.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(instructions).toHaveValue("");
  expect(await saved()).toBe("Unsaved instructions in the first window.");
  await page
    .getByRole("button", { name: "Save global instructions", exact: true })
    .click();
  await expect(instructions).toHaveJSProperty("readOnly", true);
  await expect(other.getByLabel("Global agent instructions")).toHaveValue("");
  await expect.poll(saved).toBeUndefined();
  await instructions.scrollIntoViewIfNeeded();
  await saveEvidence(
    page,
    test.info().outputPath("global-instructions-readonly.png"),
  );
  await page
    .getByRole("button", { name: "Edit global instructions", exact: true })
    .click();
  await instructions.fill("Never saved.");
  await page.reload();
  await expect(page.getByLabel("Global agent instructions")).toHaveJSProperty(
    "readOnly",
    true,
  );
  await expect(page.getByLabel("Global agent instructions")).toHaveValue("");
  await other.close();
  await page.evaluate(() => localStorage.setItem("theme", "dark"));
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("#loading-screen")).toHaveCount(0);
  await expect(instructions).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await instructions.scrollIntoViewIfNeeded();
  await saveEvidence(
    page,
    test.info().outputPath("global-instructions-readonly-dark.png"),
  );
  await page
    .getByRole("button", { name: "Edit global instructions", exact: true })
    .click();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(instructions).toHaveCSS("outline-style", "solid");
  await saveEvidence(
    page,
    test.info().outputPath("global-instructions-edit-dark.png"),
  );
});

test("App instructions are collapsed, read-only, and follow the provider tab", async ({
  page,
}) => {
  await page.goto("/?debug=markdown-settings&section=agent");
  const row = page.locator('[data-settings-row-id="agent-app-instructions"]');
  await expect(
    row.getByText("App instructions", { exact: true }),
  ).toBeVisible();
  await row
    .getByRole("button", { name: "About app instructions", exact: true })
    .hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Sent by the app to every chat. Not editable.",
  );
  const text = page.getByLabel("App instructions", { exact: true });
  await expect(text).toHaveCount(0);

  const show = row.getByRole("button", {
    name: "Show app instructions",
    exact: true,
  });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await show.click();
  await expect(text).toHaveJSProperty("readOnly", true);
  await page.getByRole("tab", { name: "Codex", exact: true }).click();
  await expect(text).toHaveValue(/for codex\./);
  await page.getByRole("tab", { name: /Claude Code/ }).click();
  await expect(text).toHaveValue(/for claude\./);
  await text.scrollIntoViewIfNeeded();
  await saveEvidence(page, test.info().outputPath("app-instructions-open.png"));

  const roles = page.getByRole("tablist", { name: "Instructions role" });
  const author = roles.getByRole("tab", { name: "Author" });
  const reviewer = roles.getByRole("tab", { name: "Reviewer" });
  await expect(author).toHaveAttribute("aria-selected", "true");
  await author.press("ArrowRight");
  await expect(reviewer).toBeFocused();
  await expect(reviewer).toHaveAttribute("aria-selected", "true");
  await expect(text).toHaveValue(
    /^Demo Reviewer app instructions for claude\./,
  );
  await saveEvidence(
    page,
    test.info().outputPath("app-instructions-reviewer.png"),
  );
  await reviewer.press("Home");
  await expect(author).toBeFocused();
  await expect(text).toHaveValue(/^Demo app instructions for claude\./);

  await row
    .getByRole("button", { name: "Hide app instructions", exact: true })
    .click();
  await expect(text).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();
  await saveEvidence(
    page,
    test.info().outputPath("app-instructions-closed.png"),
  );
});

test("Global Instructions and the Prompt Library follow the shared role tabs", async ({
  page,
}) => {
  await page.goto("/?debug=markdown-settings&section=agent");
  const roles = page.getByRole("tablist", { name: "Instructions role" });
  const selectRole = (name: "Author" | "Reviewer") =>
    roles.getByRole("tab", { name, exact: true }).click();
  const library = page.locator('[data-settings-row-id="agent-prompt-library"]');
  const instructions = page.getByLabel("Global agent instructions");
  const edit = page.getByRole("button", { name: "Edit global instructions" });
  const save = page.getByRole("button", { name: "Save global instructions" });
  const reset = page
    .locator('[data-settings-row-id="agent-global-instructions"]')
    .locator("../..")
    .getByRole("button", { name: "Reset", exact: true });

  await expect(instructions).toHaveValue("");
  await expect(
    library.getByText("Improve writing", { exact: true }),
  ).toBeVisible();
  await edit.click();
  await instructions.fill("Keep Author terminology.");
  await selectRole("Reviewer");
  await expect(instructions).toHaveValue(/You are the second reader/);
  await expect(
    library.getByText("Check my draft", { exact: true }),
  ).toHaveCount(1);
  await expect(
    library.getByText("Retry response", { exact: true }),
  ).toHaveCount(0);
  await expect(
    library.getByText("Suggest wording", { exact: true }),
  ).toBeVisible();
  await expect(
    library.getByText("Improve writing", { exact: true }),
  ).toHaveCount(0);
  const reviewerDefault = await instructions.inputValue();
  await page.getByRole("button", { name: "About global instructions" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Used in Duet review requests.",
  );
  await edit.click();
  await instructions.fill("Check the paper's results first.");
  await save.click();

  await selectRole("Author");
  await expect(instructions).toHaveValue("Keep Author terminology.");
  await save.click();
  await selectRole("Reviewer");
  await expect(instructions).toHaveValue("Check the paper's results first.");
  await edit.click();
  await reset.click();
  await expect(instructions).toHaveValue(reviewerDefault);
  await save.click();
  await selectRole("Author");
  await expect(instructions).toHaveValue("Keep Author terminology.");
  await edit.click();
  await reset.click();
  await expect(instructions).toHaveValue("");
  await save.click();

  await selectRole("Reviewer");
  await page.reload();
  await expect(instructions).toHaveValue("");
  await expect(
    roles.getByRole("tab", { name: "Author", selected: true }),
  ).toBeVisible();
  await expect(
    library.getByText("Improve writing", { exact: true }),
  ).toBeVisible();
  await selectRole("Reviewer");
  await expect(instructions).toHaveValue(reviewerDefault);
  await saveEvidence(
    page,
    test.info().outputPath("reviewer-global-instructions.png"),
  );
});

test("the Prompts tabs and library stay available with all agents disabled", async ({
  page,
}) => {
  await page.goto("/?debug=markdown-settings&section=agent");
  await page.evaluate(async () => {
    const { useSettingsStore } = await import(
      "/src/renderer/stores/settings-store.ts"
    );
    useSettingsStore.setState({
      enabledProviders: {
        claude: false,
        codex: false,
        pi: false,
        antigravity: false,
      },
    });
  });
  const roles = page.getByRole("tablist", { name: "Instructions role" });
  await expect(
    page.locator("main").getByText("Prompts", { exact: true }),
  ).toBeVisible();
  await roles.getByRole("tab", { name: "Reviewer" }).click();
  const panel = page.getByRole("tabpanel", { name: "Reviewer" });
  await expect(panel.getByRole("status")).toHaveText("No agent is enabled.");
  await expect(
    panel.getByText("App instructions", { exact: true }),
  ).toBeHidden();
  await expect(
    panel.getByText("Global Instructions", { exact: true }),
  ).toBeHidden();
  await expect(
    panel.getByText("Suggest wording", { exact: true }),
  ).toBeVisible();
});

test("Settings search jumps to each Prompts row", async ({ page }) => {
  await page.goto("/?debug=markdown-settings&section=agent");
  const search = page.getByRole("searchbox", { name: "Search settings" });
  for (const [label, id] of [
    ["App instructions", "agent-app-instructions"],
    ["Global Instructions", "agent-global-instructions"],
    ["Prompt Library", "agent-prompt-library"],
  ]) {
    await search.fill(label);
    await page
      .getByRole("navigation")
      .getByRole("button", { name: new RegExp(`^${label}`) })
      .click();
    await expect(
      page.locator(`[data-settings-row-id="${id}"]`),
    ).toBeInViewport();
  }
});
