import { expect, type Page, test } from "@playwright/test";

// These tests cover returning-user creation flows, not first-run onboarding.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "catalex-onboarding",
      JSON.stringify({ state: { completed: true, step: 3 }, version: 0 }),
    );
  });
});

type NewProjectHarness = {
  dialogRequests: Array<{ title?: string; directory?: boolean }>;
  gitRoots: string[];
  madeDirectories: string[];
  writtenFiles: Array<{ path: string; content: string }>;
  cloneRequests: Array<Record<string, string>>;
  openedProjects: string[];
};

type HarnessWindow = Window & { __newProjectFlow?: NewProjectHarness };

async function enableProjectActions(page: Page) {
  await page.evaluate(async () => {
    const [{ useClaudeSetupStore }, { useCodexSetupStore }] = await Promise.all(
      [
        import("/src/renderer/stores/claude-setup-store.ts"),
        import("/src/renderer/stores/codex-setup-store.ts"),
      ],
    );
    useClaudeSetupStore.setState({
      status: "ready",
      version: "test",
      accountEmail: "test@example.com",
    });
    useCodexSetupStore.setState({
      status: "ready",
      version: "test",
      accountLabel: "test",
    });
  });
}

/**
 * Installs the shared browser mocks plus the native calls the popup makes.
 * `dialogPaths` answers successive native folder pickers in order.
 */
async function installProjectMocks(
  page: Page,
  options: {
    dialogPaths?: string[];
    overleafToken?: string | null;
    clonedProjectPath?: string;
  } = {},
) {
  await page.evaluate(
    async ({ dialogPaths, overleafToken, clonedProjectPath }) => {
      const { ensureDesktopBrowserMocks } = await import(
        "/src/renderer/dev/desktop-browser-mocks.ts"
      );
      ensureDesktopBrowserMocks();

      type TauriInternals = {
        invoke: (
          command: string,
          args?: unknown,
          options?: { headers?: Record<string, string> },
        ) => Promise<unknown>;
      };
      const win = window as Window & {
        __TAURI_INTERNALS__: TauriInternals;
        __newProjectFlow?: {
          dialogRequests: Array<{ title?: string; directory?: boolean }>;
          gitRoots: string[];
          madeDirectories: string[];
          writtenFiles: Array<{ path: string; content: string }>;
          cloneRequests: Array<Record<string, string>>;
          openedProjects: string[];
        };
      };
      const originalInvoke = win.__TAURI_INTERNALS__.invoke;
      const pendingDialogPaths = [...dialogPaths];
      const harness = {
        dialogRequests: [] as Array<{ title?: string; directory?: boolean }>,
        gitRoots: [] as string[],
        madeDirectories: [] as string[],
        writtenFiles: [] as Array<{ path: string; content: string }>,
        cloneRequests: [] as Array<Record<string, string>>,
        openedProjects: [] as string[],
      };
      win.__newProjectFlow = harness;

      win.__TAURI_INTERNALS__.invoke = async (command, args, invokeOptions) => {
        const record = (args ?? {}) as Record<string, unknown>;
        if (command === "plugin:path|resolve_directory") return "/Users/test";
        if (command === "plugin:path|join") {
          return (record.paths as string[]).join("/").replace(/\/+/g, "/");
        }
        if (command === "plugin:dialog|open") {
          const dialogOptions = (record.options ?? {}) as {
            title?: string;
            directory?: boolean;
          };
          harness.dialogRequests.push({
            title: dialogOptions.title,
            directory: dialogOptions.directory,
          });
          return pendingDialogPaths.shift() ?? null;
        }
        if (command === "plugin:fs|stat") {
          // Paths with an extension are files; everything else is a folder.
          const isDirectory = !/\.[a-z0-9]+$/i.test(String(record.path));
          return {
            isDirectory,
            isFile: !isDirectory,
            isSymlink: false,
            size: 0,
            mtime: null,
          };
        }
        if (command === "plugin:fs|mkdir") {
          harness.madeDirectories.push(String(record.path));
          return null;
        }
        if (command === "plugin:fs|exists") return false;
        if (command === "git_project_init") {
          harness.gitRoots.push(String(record.projectRoot));
          return null;
        }
        if (command === "git_overleaf_token_detect") return overleafToken;
        if (command === "git_overleaf_clone") {
          harness.cloneRequests.push(record as Record<string, string>);
          return { projectPath: clonedProjectPath, credentialWarning: null };
        }
        if (command === "git_clone") {
          harness.cloneRequests.push(record as Record<string, string>);
          return clonedProjectPath;
        }
        if (command === "plugin:fs|write_text_file") {
          const encodedPath = invokeOptions?.headers?.path ?? "";
          harness.writtenFiles.push({
            path: decodeURIComponent(encodedPath),
            content: new TextDecoder().decode(args as Uint8Array),
          });
          return null;
        }
        if (command === "prepare_project_storage") {
          harness.openedProjects.push(
            String(record.projectRoot ?? record.projectPath ?? ""),
          );
          return null;
        }
        if (command === "plugin:fs|read_dir") {
          return [
            {
              name: "main.tex",
              isDirectory: false,
              isFile: true,
              isSymlink: false,
            },
          ];
        }
        if (command === "plugin:fs|read_text_file") {
          return "\\documentclass{article}\n\\begin{document}\n\\end{document}\n";
        }
        return originalInvoke(command, args, invokeOptions);
      };
    },
    {
      dialogPaths: options.dialogPaths ?? [],
      overleafToken: options.overleafToken ?? null,
      clonedProjectPath: options.clonedProjectPath ?? "/tmp/cloned-project",
    },
  );
}

async function readHarness(page: Page) {
  return page.evaluate(
    () => (window as HarnessWindow).__newProjectFlow as NewProjectHarness,
  );
}

async function recentProjects(page: Page) {
  return page.evaluate(async () => {
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    return useProjectStore
      .getState()
      .recentProjects.map(({ path, role, name }) => ({ path, role, name }));
  });
}

async function setWelcomeAnimationTime(page: Page, currentTime: number) {
  await page.evaluate((time) => {
    for (const animation of document.getAnimations()) {
      const animationName =
        "animationName" in animation ? String(animation.animationName) : "";
      if (!animationName.startsWith("welcome-empty-")) continue;
      animation.pause();
      animation.currentTime = time;
    }
  }, currentTime);
}

async function openWelcome(page: Page) {
  await page.setViewportSize({ width: 1120, height: 780 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator("#loading-screen").waitFor({ state: "detached" });
  await enableProjectActions(page);
}

function newProjectDialog(page: Page) {
  return page.getByRole("dialog", { name: "New Project" });
}

function sourceButton(page: Page, name: string) {
  return newProjectDialog(page)
    .getByRole("group", { name: "Project source" })
    .getByRole("button", { name, exact: true });
}

function roleButton(page: Page, name: "Author" | "Reviewer") {
  return newProjectDialog(page)
    .getByRole("group", { name: "Role" })
    .getByRole("button", { name: new RegExp(`^${name}`) });
}

test("opens the new-project popup below the welcome cat", async ({ page }) => {
  await openWelcome(page);

  const trigger = page.getByTestId("welcome-new-project-trigger");
  await expect(trigger).toBeEnabled();
  await expect(trigger).toHaveText("New Project");
  await expect(page.getByTestId("welcome-empty-projects")).toBeVisible();
  await expect(page.getByTestId("welcome-empty-project-arrow")).toBeVisible();
  await expect(page.getByTestId("welcome-empty-project-note")).toHaveText(
    "Start a new projectfrom here",
  );
  const animationDelays = await page.evaluate(() => {
    const selectors = [
      '[data-testid="welcome-empty-project-arrow-stroke"]',
      '[data-testid="welcome-empty-project-arrow-head-upper"]',
      '[data-testid="welcome-empty-project-arrow-head-lower"]',
      '[data-testid="welcome-empty-project-note-line-first"]',
      '[data-testid="welcome-empty-project-note-line-second"]',
    ];

    return selectors.map((selector) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing animated element: ${selector}`);
      return getComputedStyle(element).animationDelay;
    });
  });
  expect(animationDelays).toEqual([
    "0.35s",
    "1.05s",
    "1.11s",
    "1.37s, 1.99s",
    "2.03s, 2.39s",
  ]);

  await setWelcomeAnimationTime(page, 300);
  await expect(
    page.getByTestId("welcome-empty-project-arrow-stroke"),
  ).toHaveCSS("opacity", "0");

  await setWelcomeAnimationTime(page, 400);
  await expect(
    page.getByTestId("welcome-empty-project-arrow-stroke"),
  ).toHaveCSS("opacity", "1");

  await setWelcomeAnimationTime(page, 400);
  await expect(
    page.getByTestId("welcome-empty-project-arrow-head-upper"),
  ).toHaveCSS("opacity", "0");
  await expect(
    page.getByTestId("welcome-empty-project-arrow-head-lower"),
  ).toHaveCSS("opacity", "0");

  await setWelcomeAnimationTime(page, 1080);
  await expect(
    page.getByTestId("welcome-empty-project-arrow-head-upper"),
  ).toHaveCSS("opacity", "1");
  await expect(
    page.getByTestId("welcome-empty-project-arrow-head-lower"),
  ).toHaveCSS("opacity", "0");

  await setWelcomeAnimationTime(page, 2500);
  await expect(
    page.getByTestId("welcome-empty-project-arrow-head-lower"),
  ).toHaveCSS("opacity", "1");
  await expect(page.getByRole("columnheader", { name: "Title" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("columnheader", { name: "Last Modified" }),
  ).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Actions" })).toHaveCount(
    0,
  );

  await installProjectMocks(page);
  await trigger.click();

  // The button opens the popup directly; there is no intermediate menu.
  const dialog = newProjectDialog(page);
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("new-project-dialog")).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  await expect(dialog).toHaveCSS("border-radius", "20px");

  const sources = dialog
    .getByRole("group", { name: "Project source" })
    .getByRole("button");
  await expect(sources).toHaveText(["Folder", "Overleaf", "Git", "Blank"]);
  expect(
    await sources.evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("aria-label")),
    ),
  ).toEqual([
    "Open Folder",
    "Import from Overleaf",
    "Clone with Git",
    "Blank Document",
  ]);
  await expect(sourceButton(page, "Open Folder")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  for (const name of [
    "Import from Overleaf",
    "Clone with Git",
    "Blank Document",
  ]) {
    await expect(sourceButton(page, name)).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  }
  const roles = dialog.getByRole("group", { name: "Role" }).getByRole("button");
  await expect(roles).toHaveCount(2);
  await expect(roles.nth(0)).toHaveAccessibleName(
    "Author Write and revise your paper",
  );
  await expect(roles.nth(1)).toHaveAccessibleName(
    "Reviewer Guided conference paper review",
  );
  // Each role is one row, and the fixed-role rule is a tooltip on the heading.
  const roleRows = await roles.evaluateAll((rows) =>
    rows.map((row) => row.getBoundingClientRect().height),
  );
  expect(Math.max(...roleRows)).toBeLessThan(40);
  const descriptionLefts = await Promise.all(
    ["Write and revise your paper", "Guided conference paper review"].map(
      async (text) => (await dialog.getByText(text).boundingBox())!.x,
    ),
  );
  expect(descriptionLefts[0]).toBe(descriptionLefts[1]);
  // The label and its explanation share one text baseline.
  const baselines = await roles.nth(0).evaluate((row) => {
    const bottom = (text: string) => {
      const range = document.createRange();
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const hidden = node.parentElement?.closest("[aria-hidden]");
        if (node.textContent !== text || hidden) continue;
        // A zero-height inline-block at the end of the text sits on its baseline.
        const probe = document.createElement("span");
        probe.style.cssText = "display:inline-block;width:0;height:0";
        node.parentElement!.appendChild(probe);
        const y = probe.getBoundingClientRect().bottom;
        probe.remove();
        range.detach();
        return y;
      }
      throw new Error(`Missing text: ${text}`);
    };
    return [bottom("Author"), bottom("Write and revise your paper")];
  });
  expect(Math.abs(baselines[0] - baselines[1])).toBeLessThanOrEqual(0.5);
  await dialog.getByRole("button", { name: "About project roles" }).hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "A project keeps its role. Add the same folder again to use the other one.",
  );
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "test-results/new-project-role-tooltip.png",
    fullPage: true,
  });
  await page.mouse.move(5, 5);
  await expect(roleButton(page, "Author")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(roleButton(page, "Reviewer")).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  // Open Folder: the name waits for a folder, and nothing is created.
  const name = dialog.getByLabel("Name", { exact: true });
  await expect(name).toHaveValue("");
  const folderBox = dialog.getByTestId("new-project-folder-box");
  await expect(
    folderBox.getByRole("button", { name: "Add Folder" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Open Project" }),
  ).toBeDisabled();
  await expect(dialog.getByText(/The project will be created at/)).toHaveCount(
    0,
  );
  await expect(page.getByTestId("welcome-empty-projects")).toBeVisible();

  await expect
    .poll(() =>
      page
        .getByTestId("welcome-empty-project-note-line-second")
        .evaluate((element) => getComputedStyle(element).clipPath),
    )
    .toBe("none");
  await page.waitForTimeout(250);
  const catBounds = await page.getByAltText("Catalex cat leaf").boundingBox();
  const triggerBounds = await trigger.boundingBox();
  const dialogBounds = await dialog.boundingBox();
  expect(catBounds).not.toBeNull();
  expect(triggerBounds).not.toBeNull();
  expect(dialogBounds).not.toBeNull();
  expect(triggerBounds!.y).toBeGreaterThanOrEqual(
    catBounds!.y + catBounds!.height,
  );
  expect(dialogBounds!.y).toBeGreaterThanOrEqual(0);
  expect(dialogBounds!.y + dialogBounds!.height).toBeLessThanOrEqual(780);
  await page.screenshot({
    path: "test-results/welcome-new-project-dialog.png",
    fullPage: true,
  });

  // Blank Document
  await sourceButton(page, "Blank Document").click();
  await expect(sourceButton(page, "Blank Document")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(sourceButton(page, "Open Folder")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(
    dialog.getByRole("checkbox", { name: "Initialize Git" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("button", { name: "Choose", exact: true }),
  ).toBeVisible();
  await expect(name).toHaveValue(/^New Project \d{8}$/);
  const localPath = dialog.getByLabel("Local Path");
  await expect(localPath).toHaveValue("/Users/test/Documents/Catalex");
  await expect(
    dialog.getByText(/The project will be created at/),
  ).toContainText("/Users/test/Documents/Catalex/New Project");
  await expect(
    dialog.getByRole("button", { name: "Create Project" }),
  ).toBeEnabled();
  await expect(dialog.getByTestId("new-project-folder-box")).toHaveCount(0);
  const controlRadii = await Promise.all([
    localPath.evaluate((element) => getComputedStyle(element).borderRadius),
    dialog
      .getByRole("button", { name: "Choose", exact: true })
      .evaluate((element) => getComputedStyle(element).borderRadius),
  ]);
  expect(controlRadii[0]).toBe(controlRadii[1]);
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "test-results/new-project-blank.png",
    fullPage: true,
  });

  // The popup survives an overlay click and closes with Escape.
  await page
    .locator('[data-slot="dialog-overlay"]')
    .click({ position: { x: 10, y: 10 }, force: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Every request starts from a clean form in Open Folder mode.
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(sourceButton(page, "Open Folder")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(name).toHaveValue("");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("welcome-empty-projects")).toBeVisible();

  // Import from Overleaf without a saved token.
  await trigger.click();
  await sourceButton(page, "Import from Overleaf").click();
  await expect(dialog.getByLabel("Access Token")).toHaveValue("");
  await expect(dialog.getByLabel("Access Token")).toHaveAttribute(
    "placeholder",
    "Paste your Overleaf access token",
  );
  await expect(name).toHaveValue("");
  await expect(
    dialog.getByRole("button", { name: "Clone Project" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.evaluate(async () => {
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    useProjectStore.getState().addRecentProject("/tmp/Welcome Test Project");
  });
  await expect(page.getByTestId("welcome-empty-projects")).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Title" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Last Modified" }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Actions" }),
  ).toBeVisible();
});

test("creates only main.tex and initializes Git for a blank project", async ({
  page,
}) => {
  await openWelcome(page);
  await installProjectMocks(page, {
    dialogPaths: ["/tmp/finder-picked-project"],
  });

  await page.getByTestId("welcome-new-project-trigger").click();
  await sourceButton(page, "Blank Document").click();

  const dialog = newProjectDialog(page);
  const name = dialog.getByLabel("Name", { exact: true });
  const localPath = dialog.getByLabel("Local Path");
  const initializeGit = dialog.getByRole("checkbox", {
    name: "Initialize Git",
  });

  await expect(name).toHaveValue(/^New Project \d{8}$/);
  await expect(localPath).toHaveValue("/Users/test/Documents/Catalex");
  await expect(initializeGit).toBeChecked();
  await initializeGit.click();
  await expect(initializeGit).not.toBeChecked();
  await initializeGit.click();
  await expect(initializeGit).toBeChecked();

  await dialog.getByRole("button", { name: "Choose", exact: true }).click();
  await expect(localPath).toHaveValue("/tmp/finder-picked-project");
  await name.fill("Typed Blank Project");
  await localPath.fill("/tmp/typed-projects");
  await expect(
    dialog.getByText(/The project will be created at/),
  ).toContainText("/tmp/typed-projects/Typed Blank Project");
  await dialog.getByRole("button", { name: "Create Project" }).click();

  await expect
    .poll(async () => (await readHarness(page)).gitRoots)
    .toContain("/tmp/typed-projects/Typed Blank Project");
  await expect(dialog).toBeHidden();

  const creation = await readHarness(page);
  expect(creation.madeDirectories).toContain(
    "/tmp/typed-projects/Typed Blank Project",
  );
  expect(creation.writtenFiles).toHaveLength(1);
  expect(creation.writtenFiles[0].path).toBe(
    "/tmp/typed-projects/Typed Blank Project/main.tex",
  );
  expect(creation.writtenFiles[0].content).toContain(
    "\\documentclass[12pt]{article}",
  );
  expect((await recentProjects(page))[0]).toEqual({
    path: "/tmp/typed-projects/Typed Blank Project",
    role: "author",
    name: "Typed Blank Project",
  });
});

test("clones an Overleaf Git project from the popup", async ({ page }) => {
  await openWelcome(page);
  await installProjectMocks(page, {
    dialogPaths: ["/tmp/overleaf-projects"],
    overleafToken: "saved-token",
    clonedProjectPath: "/tmp/typed-overleaf/Overleaf Paper",
  });

  await page.getByTestId("welcome-new-project-trigger").click();
  await sourceButton(page, "Import from Overleaf").click();

  const dialog = newProjectDialog(page);
  const cloneCommand = dialog.getByLabel("Git Clone Command");
  const accessToken = dialog.getByLabel("Access Token");
  const name = dialog.getByLabel("Name", { exact: true });
  const localPath = dialog.getByLabel("Local Path");
  const target = dialog.getByText(/The project will be created at/);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("border-radius", "20px");
  await expect(dialog.getByLabel("Local Name")).toHaveCount(0);
  await expect(cloneCommand).toHaveAttribute(
    "placeholder",
    "git clone https://git@git.overleaf.com/....",
  );
  await expect(accessToken).toHaveValue("saved-token");
  await expect(dialog.getByText("Existing token found")).toBeVisible();
  await expect(localPath).toHaveValue("/Users/test/Documents/Catalex");
  await expect(name).toHaveValue("");
  await expect(target).toContainText("—");

  await cloneCommand.fill(
    "git clone https://git@git.overleaf.com/6a60d23e3849ddde7938c854",
  );
  await expect(name).toHaveValue("6a60d23e3849ddde7938c854");
  await expect(target).toContainText(
    "/Users/test/Documents/Catalex/6a60d23e3849ddde7938c854",
  );
  await name.fill("Overleaf Paper");
  await expect(target).toContainText(
    "/Users/test/Documents/Catalex/Overleaf Paper",
  );
  await dialog.getByRole("button", { name: "Choose", exact: true }).click();
  await expect(localPath).toHaveValue("/tmp/overleaf-projects");
  await localPath.fill("/tmp/typed-overleaf");
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "test-results/new-project-overleaf.png",
    fullPage: true,
  });

  await page
    .locator('[data-slot="dialog-overlay"]')
    .click({ position: { x: 10, y: 10 }, force: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Clone Project" }).click();

  await expect
    .poll(async () => (await readHarness(page)).cloneRequests)
    .toEqual([
      {
        cloneCommand:
          "git clone https://git@git.overleaf.com/6a60d23e3849ddde7938c854",
        accessToken: "saved-token",
        localName: "Overleaf Paper",
        localPath: "/tmp/typed-overleaf",
      },
    ]);
  await expect(dialog).toBeHidden();
  expect((await recentProjects(page))[0]).toEqual({
    path: "/tmp/typed-overleaf/Overleaf Paper",
    role: "author",
    name: "Overleaf Paper",
  });
});

test("clones any Git repository without asking for a token", async ({
  page,
}) => {
  await openWelcome(page);
  await installProjectMocks(page, {
    clonedProjectPath: "/Users/test/Documents/Catalex/thesis",
  });

  await page.getByTestId("welcome-new-project-trigger").click();
  await sourceButton(page, "Clone with Git").click();

  const dialog = newProjectDialog(page);
  const repository = dialog.getByLabel("Repository URL");
  const name = dialog.getByLabel("Name", { exact: true });
  const clone = dialog.getByRole("button", { name: "Clone Project" });
  await expect(repository).toHaveAttribute(
    "placeholder",
    "https://github.com/owner/repository.git",
  );
  await expect(dialog.getByLabel("Access Token")).toHaveCount(0);
  await expect(dialog.getByLabel("Local Path")).toHaveValue(
    "/Users/test/Documents/Catalex",
  );
  await expect(name).toHaveValue("");
  await expect(clone).toBeDisabled();

  // The name follows the repository, for URLs and whole clone commands.
  await repository.fill("git@github.com:owner/paper.git");
  await expect(name).toHaveValue("paper");
  await repository.fill("git clone https://github.com/owner/thesis.git");
  await expect(name).toHaveValue("thesis");
  await expect(
    dialog.getByText(/The project will be created at/),
  ).toContainText("/Users/test/Documents/Catalex/thesis");
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "test-results/new-project-git.png",
    fullPage: true,
  });
  await roleButton(page, "Reviewer").click();
  await clone.click();

  await expect
    .poll(async () => (await readHarness(page)).cloneRequests)
    .toEqual([
      {
        repository: "git clone https://github.com/owner/thesis.git",
        localName: "thesis",
        localPath: "/Users/test/Documents/Catalex",
      },
    ]);
  await expect(dialog).toBeHidden();
  expect((await recentProjects(page))[0]).toEqual({
    path: "/Users/test/Documents/Catalex/thesis",
    role: "reviewer",
    name: "thesis",
  });
});

for (const role of ["Author", "Reviewer"] as const) {
  test(`opens a chosen folder with a custom name as ${role}`, async ({
    page,
  }) => {
    await openWelcome(page);
    await installProjectMocks(page, {
      dialogPaths: ["/tmp/papers/first-draft", "/tmp/papers/paper-draft"],
    });

    await page.getByTestId("welcome-new-project-trigger").click();
    const dialog = newProjectDialog(page);
    const name = dialog.getByLabel("Name", { exact: true });
    const folderBox = dialog.getByTestId("new-project-folder-box");
    const submit = dialog.getByRole("button", { name: "Open Project" });
    await expect(submit).toBeDisabled();

    await folderBox.getByRole("button", { name: "Add Folder" }).click();
    await expect(folderBox).toContainText("/tmp/papers/first-draft");
    await expect(name).toHaveValue("first-draft");
    await expect(submit).toBeEnabled();

    // An unedited name follows the chosen folder.
    await folderBox.getByRole("button", { name: "Change" }).click();
    await expect(folderBox).toContainText("/tmp/papers/paper-draft");
    await expect(folderBox).not.toContainText("first-draft");
    await expect(name).toHaveValue("paper-draft");
    expect((await readHarness(page)).dialogRequests).toEqual([
      { title: "Open Project Folder", directory: true },
      { title: "Open Project Folder", directory: true },
    ]);

    await name.fill("My Custom Paper");
    await roleButton(page, role).click();
    await expect(roleButton(page, role)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      roleButton(page, role === "Author" ? "Reviewer" : "Author"),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(
      dialog.getByText(/The project will be created at/),
    ).toHaveCount(0);
    await page.screenshot({
      path: `test-results/new-project-open-folder-${role.toLowerCase()}.png`,
      fullPage: true,
    });
    await submit.click();

    await expect
      .poll(() => recentProjects(page))
      .toEqual([
        {
          path: "/tmp/papers/paper-draft",
          role: role.toLowerCase(),
          name: "My Custom Paper",
        },
      ]);
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("welcome-layout")).toHaveCount(0);
    // No project files are created for an existing folder.
    const flow = await readHarness(page);
    expect(flow.madeDirectories).toEqual([]);
    expect(flow.writtenFiles).toEqual([]);
    expect(flow.gitRoots).toEqual([]);
  });
}

test("marks the role a folder is already listed under", async ({ page }) => {
  await openWelcome(page);
  await installProjectMocks(page, { dialogPaths: ["/tmp/papers/listed"] });
  await page.evaluate(async () => {
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    useProjectStore
      .getState()
      .addRecentProject("/tmp/papers/listed", "author", "Listed Paper");
  });

  await page.getByTestId("welcome-new-project-trigger").click();
  const dialog = newProjectDialog(page);
  const roles = dialog.getByRole("group", { name: "Role" });
  await expect(roles.getByText("Added", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Add Folder" }).click();

  // The folder is one project per role: only Author is listed so far.
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Listed Paper",
  );
  await expect(roles.getByText("Added", { exact: true })).toHaveCount(1);
  const badge = await roles.getByText("Added", { exact: true }).boundingBox();
  const author = await roleButton(page, "Author").boundingBox();
  const reviewer = await roleButton(page, "Reviewer").boundingBox();
  expect(badge!.y).toBeGreaterThanOrEqual(author!.y);
  expect(badge!.y + badge!.height).toBeLessThanOrEqual(reviewer!.y);
  await roleButton(page, "Reviewer").click();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "listed",
  );
  await page.waitForTimeout(250);
  await page.screenshot({
    path: "test-results/new-project-role-added.png",
    fullPage: true,
  });
});

test("a folder dropped on Welcome opens the popup with that folder", async ({
  page,
}) => {
  await openWelcome(page);
  await installProjectMocks(page);
  await page.evaluate(async () => {
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    useProjectStore.getState().addRecentProject("/tmp/Existing Project");
  });
  const dialog = newProjectDialog(page);
  // The Welcome drop listener attaches only once the desktop bridge exists. In
  // Electron it exists before the first render; the browser mocks above are
  // installed later, so opening and closing the popup re-attaches it.
  await page.getByTestId("welcome-new-project-trigger").click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  const drop = async (testId: string, paths: string[]) => {
    const bounds = await page.getByTestId(testId).boundingBox();
    expect(bounds).not.toBeNull();
    await page.evaluate(
      async ({ paths, x, y }) => {
        const internals = (
          window as Window & {
            __TAURI_INTERNALS__: {
              invoke: (command: string, args?: unknown) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        await internals.invoke("plugin:event|emit", {
          event: "tauri://drag-drop",
          payload: { paths, position: { x, y } },
        });
      },
      {
        paths,
        x: bounds!.x + bounds!.width / 2,
        y: bounds!.y + bounds!.height / 2,
      },
    );
  };

  // A dropped file is not a project.
  await drop("welcome-project-drop-area", ["/tmp/notes.pdf"]);
  await page.waitForTimeout(250);
  await expect(dialog).toBeHidden();

  await drop("welcome-project-drop-area", [
    "/tmp/notes.pdf",
    "/tmp/Dropped Paper",
  ]);
  await expect(dialog).toBeVisible();
  await expect(sourceButton(page, "Open Folder")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const folderBox = dialog.getByTestId("new-project-folder-box");
  await expect(folderBox).toContainText("/tmp/Dropped Paper");
  await expect(folderBox.getByRole("button", { name: "Change" })).toBeVisible();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Dropped Paper",
  );
  await expect(
    dialog.getByRole("button", { name: "Open Project" }),
  ).toBeEnabled();
  await page.screenshot({
    path: "test-results/new-project-dropped-folder.png",
    fullPage: true,
  });
  // The drop alone does not add a recent project.
  expect(await recentProjects(page)).toEqual([
    {
      path: "/tmp/Existing Project",
      role: "author",
      name: "Existing Project",
    },
  ]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await drop("welcome-sidebar-drop-area", ["/tmp/Sidebar Paper"]);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("new-project-folder-box")).toContainText(
    "/tmp/Sidebar Paper",
  );
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Sidebar Paper",
  );
});
