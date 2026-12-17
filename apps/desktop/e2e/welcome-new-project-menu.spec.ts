import { expect, type Page, test } from "@playwright/test";
import { saveEvidence } from "./evidence";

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
      const reviewerProjectId = crypto.randomUUID();
      const reviewId = crypto.randomUUID();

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
          return originalInvoke(command, args, invokeOptions);
        }
        if (command === "desktop:reviewer:context") {
          const projectRoot = harness.openedProjects.at(-1);
          if (!projectRoot) throw new Error("No active review project");
          return {
            projectRoot,
            agentProjectRoot: `/tmp/reviews/${reviewId}/project`,
            project: {
              id: reviewerProjectId,
              role: "reviewer",
              review: { version: 1, id: reviewId, reviewerProjectId },
              reviewFiles: { revision: 0, paths: [] },
            },
          };
        }
        if (command === "desktop:reviewer:leave") return null;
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
  await saveEvidence(page, {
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
  await saveEvidence(page, {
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
  await saveEvidence(page, {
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

test("creates only main.tex and initializes Git for a blank project @core", async ({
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
  await saveEvidence(page, {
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
  await saveEvidence(page, {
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
    await saveEvidence(page, {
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

    // Returning to Welcome uses the same close transition in both roles.
    await page.evaluate(() => {
      const start = document.startViewTransition.bind(document);
      const directions: string[] = [];
      Object.assign(window, { __closeDirections: directions });
      document.startViewTransition = (update) => {
        directions.push(
          document.documentElement.dataset.projectNavigation ?? "",
        );
        return start(update);
      };
    });
    await page.getByRole("button", { name: "Close project" }).click();
    await expect(page.getByTestId("welcome-layout")).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as Window & { __closeDirections?: string[] })
            .__closeDirections,
      ),
    ).toEqual(["close"]);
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
  await saveEvidence(page, {
    path: "test-results/new-project-role-added.png",
    fullPage: true,
  });
});

for (const [rowRole, ownerRole, status] of [
  ["author", "reviewer", "Currently open as Reviewer"],
  ["reviewer", "author", "Currently open as Author"],
] as const) {
  test(`project-picker routes an occupied ${rowRole} row to its ${ownerRole} window`, async ({
    page,
  }) => {
    await openWelcome(page);
    const projectPath = "/tmp/papers/shared-paper";
    await page.evaluate(
      async ({ projectPath, rowRole, ownerRole }) => {
        const [{ useProjectStore }, { projectKey }] = await Promise.all([
          import("/src/renderer/stores/project-store.ts"),
          import("/src/project-role.ts"),
        ]);
        const owners = { [projectKey(projectPath, ownerRole)]: "other-window" };
        window.catalex = {
          windowId: "this-window",
          platform: "darwin",
          listen: () => () => {},
          emit: async () => {},
          getPathForFile: () => "",
          async invoke<T>(command: string, args?: Record<string, unknown>) {
            if (command === "desktop:project:owners")
              return { result: owners as T };
            if (command === "desktop:project:focus") {
              const { path, role } = args as {
                path: string;
                role: "author" | "reviewer";
              };
              const target = owners[projectKey(path, role)] ?? "";
              document.documentElement.dataset.focusedProjectWindow = target;
              return { result: Boolean(target) as T };
            }
            return { result: undefined };
          },
        };
        useProjectStore.getState().addRecentProject(projectPath, rowRole);
      },
      { projectPath, rowRole, ownerRole },
    );
    const row = page.locator(`[data-project-role="${rowRole}"]`);
    await expect(row.getByText(status, { exact: true })).toBeVisible();
    await expect(row).toHaveAttribute("data-occupied", "true");
    await expect(row.getByRole("button", { name: /^Remove / })).toBeDisabled();
    await expect(row.getByRole("button", { name: /to Trash$/ })).toBeDisabled();
    await row.getByRole("button", { name: "Go to window" }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-focused-project-window",
      "other-window",
    );
  });
}

test("configures a project: name, role, folder and stored data", async ({
  page,
}) => {
  await openWelcome(page);
  await page.evaluate(async () => {
    const { ensureDesktopBrowserMocks } = await import(
      "/src/renderer/dev/desktop-browser-mocks.ts"
    );
    ensureDesktopBrowserMocks();
    type Internals = {
      invoke: (command: string, args?: unknown, options?: unknown) => unknown;
    };
    const internals = (window as Window & { __TAURI_INTERNALS__: Internals })
      .__TAURI_INTERNALS__;
    const original = internals.invoke;
    const requests: unknown[] = [];
    Object.assign(window, { __configureRequests: requests });
    internals.invoke = async (command, args, options) => {
      if (command === "desktop:storage:list") {
        requests.push({ command, args });
        // Both roles of the folder are stored; only the Author one has data here.
        const stored = (id: string, role: string, totalBytes: number) => ({
          id,
          role,
          name: "iclr-2027",
          paths: ["/private/tmp/papers/iclr-2027"],
          sourceAvailable: true,
          isOpen: false,
          isRecent: true,
          totalBytes,
        });
        return {
          projects: [
            stored("11111111-1111-4111-8111-111111111111", "reviewer", 2048),
            stored(
              "22222222-2222-4222-8222-222222222222",
              "author",
              5 * 1024 ** 2,
            ),
          ],
        };
      }
      if (
        command === "open_settings_window" ||
        command === "desktop:project:relocate"
      ) {
        requests.push({ command, args });
        const target = (args as { to?: string } | undefined)?.to;
        if (target === "/tmp/papers/taken")
          throw new Error("That folder is already a project in this role");
        if (command === "open_settings_window") return null;
        // An unrelated folder is reported back until the move is forced.
        const forced = (args as { force?: boolean }).force === true;
        return {
          status:
            target === "/tmp/papers/unrelated" && !forced
              ? "mismatch"
              : "moved",
        };
      }
      if (command === "desktop:project:missing") {
        const paths = (args as { paths: string[] }).paths;
        const gone = (window as Window & { __missingFolders?: string[] })
          .__missingFolders;
        return paths.filter((folder) => gone?.includes(folder));
      }
      if (command === "plugin:dialog|open")
        return (window as Window & { __nextFolder?: string }).__nextFolder;
      return original(command, args, options);
    };
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    const store = useProjectStore.getState();
    store.addRecentProject("/tmp/papers/iclr-2027", "reviewer");
    store.addRecentProject("/tmp/papers/iclr-2027", "author");
  });
  let authorRow = page.locator(
    '[data-project-path="/tmp/papers/iclr-2027"][data-project-role="author"]',
  );
  const reviewerRow = page.locator(
    '[data-project-path="/tmp/papers/iclr-2027"][data-project-role="reviewer"]',
  );

  await authorRow.getByRole("button", { name: "Configure iclr-2027" }).click();
  const dialog = page.getByRole("dialog", { name: "Configure Project" });
  const name = dialog.getByLabel("Name", { exact: true });
  const details = dialog.getByTestId("project-configure-details");
  await expect(dialog).toHaveCSS("border-radius", "20px");
  await expect(name).toHaveValue("iclr-2027");
  // Role and folder are shown, not edited; storage is this role's project.
  await expect(details.getByText("Author", { exact: true })).toBeVisible();
  // Name and Folder are the two things Save changes; the rest is shown.
  const folderField = dialog.getByLabel("Folder", { exact: true });
  await expect(folderField).toHaveValue("/tmp/papers/iclr-2027");
  await expect(folderField).not.toBeEditable();
  await expect(details.getByRole("textbox")).toHaveCount(0);
  await expect(dialog.getByText("Details", { exact: true })).toBeVisible();
  await expect(details).toContainText("5.0 MB");
  await expect(
    dialog.getByRole("button", { name: "Manage", exact: true }),
  ).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Change" })).toHaveCount(0);
  await details
    .getByRole("button", { name: "Manage storage in Settings" })
    .click();
  expect(
    await page.evaluate(
      () =>
        (window as Window & { __configureRequests?: unknown[] })
          .__configureRequests,
    ),
  ).toEqual([
    {
      command: "desktop:storage:list",
      args: { recentPaths: ["/tmp/papers/iclr-2027"] },
    },
    {
      command: "open_settings_window",
      args: {
        section: "storage",
        project: "22222222-2222-4222-8222-222222222222",
      },
    },
  ]);
  await name.fill("Rebuttal Draft");
  await page.waitForTimeout(250);
  await saveEvidence(page, {
    path: "test-results/project-configure-dialog.png",
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // Only the Author project is renamed; both keep the same folder.
  await expect(authorRow).toContainText("Rebuttal Draft");
  await expect(authorRow).toContainText("/tmp/papers/iclr-2027");
  await expect(reviewerRow).toContainText("iclr-2027");
  await expect(reviewerRow).not.toContainText("Rebuttal Draft");
  expect(await recentProjects(page)).toEqual([
    { path: "/tmp/papers/iclr-2027", role: "author", name: "Rebuttal Draft" },
    { path: "/tmp/papers/iclr-2027", role: "reviewer", name: "iclr-2027" },
  ]);

  // Changing the folder is applied on Save and moves the stored data with it.
  const pickFolder = (folder: string) =>
    page.evaluate((next) => {
      Object.assign(window, { __nextFolder: next });
    }, folder);
  const relocations = () =>
    page.evaluate(() =>
      (
        (window as Window & { __configureRequests?: unknown[] })
          .__configureRequests ?? []
      ).filter(
        (request) =>
          (request as { command: string }).command ===
          "desktop:project:relocate",
      ),
    );
  await authorRow
    .getByRole("button", { name: "Configure Rebuttal Draft" })
    .click();
  await pickFolder("/tmp/papers/taken");
  await dialog.getByRole("button", { name: "Choose" }).click();
  await expect(folderField).toHaveValue("/tmp/papers/taken");
  expect(await relocations()).toEqual([]);
  await dialog.getByRole("button", { name: "Save" }).click();
  // A refused move keeps the popup open and the project where it was.
  await expect(dialog.getByRole("alert")).toContainText(
    "already a project in this role",
  );
  await expect(authorRow).toContainText("/tmp/papers/iclr-2027");

  // A folder with none of the project's files asks once more before moving.
  await pickFolder("/tmp/papers/unrelated");
  await dialog.getByRole("button", { name: "Choose" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "This folder has none of the files this project previously had.",
  );
  await expect(
    dialog.getByRole("button", { name: "Save Anyway" }),
  ).toBeVisible();
  // The question sits under the folder it is about, above Details.
  const questionBox = await dialog.getByRole("alert").boundingBox();
  const folderBox = await folderField.boundingBox();
  const detailsBox = await details.boundingBox();
  expect(questionBox!.y).toBeGreaterThan(folderBox!.y + folderBox!.height);
  expect(questionBox!.y + questionBox!.height).toBeLessThan(detailsBox!.y);
  await expect(authorRow).toContainText("/tmp/papers/iclr-2027");
  expect((await relocations()).at(-1)).toMatchObject({
    args: { to: "/tmp/papers/unrelated", force: false },
  });
  await page.waitForTimeout(250);
  await saveEvidence(page, {
    path: "test-results/project-configure-mismatch.png",
    fullPage: true,
  });
  // Choosing another folder withdraws the question.
  await pickFolder("/tmp/papers/iclr-2027-renamed");
  await dialog.getByRole("button", { name: "Choose" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Save" })).toBeVisible();
  await page.waitForTimeout(250);
  await saveEvidence(page, {
    path: "test-results/project-configure-folder.png",
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  expect((await relocations()).at(-1)).toEqual({
    command: "desktop:project:relocate",
    args: {
      from: "/tmp/papers/iclr-2027",
      to: "/tmp/papers/iclr-2027-renamed",
      role: "author",
      force: false,
    },
  });
  // Only the Author project moved; the Reviewer project keeps the old folder.
  expect(await recentProjects(page)).toEqual([
    {
      path: "/tmp/papers/iclr-2027-renamed",
      role: "author",
      name: "Rebuttal Draft",
    },
    { path: "/tmp/papers/iclr-2027", role: "reviewer", name: "iclr-2027" },
  ]);
  authorRow = page.locator(
    '[data-project-path="/tmp/papers/iclr-2027-renamed"][data-project-role="author"]',
  );

  await reviewerRow
    .getByRole("button", { name: "Configure iclr-2027" })
    .click();
  await expect(details.getByText("Reviewer", { exact: true })).toBeVisible();
  await expect(details).toContainText("2.0 KB");
  await page.keyboard.press("Escape");

  // Escape leaves the name alone; an empty name goes back to the folder name.
  await authorRow
    .getByRole("button", { name: "Configure Rebuttal Draft" })
    .click();
  await name.fill("Discarded");
  await page.keyboard.press("Escape");
  await expect(authorRow).toContainText("Rebuttal Draft");
  // Cancel discards a new name and a newly chosen folder alike.
  await authorRow
    .getByRole("button", { name: "Configure Rebuttal Draft" })
    .click();
  await name.fill("Also discarded");
  await pickFolder("/tmp/papers/elsewhere");
  await dialog.getByRole("button", { name: "Choose" }).click();
  await expect(folderField).toHaveValue("/tmp/papers/elsewhere");
  const footer = dialog
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button");
  await expect(footer).toHaveText(["Cancel", "Save"]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(authorRow).toContainText("Rebuttal Draft");
  await expect(authorRow).toContainText("/tmp/papers/iclr-2027-renamed");
  await authorRow
    .getByRole("button", { name: "Configure Rebuttal Draft" })
    .click();
  await expect(name).toHaveValue("Rebuttal Draft");
  await name.fill("");
  await expect(name).toHaveAttribute("placeholder", "iclr-2027-renamed");
  await name.press("Enter");
  await expect(dialog).toBeHidden();
  expect((await recentProjects(page))[0].name).toBe("iclr-2027-renamed");
  await saveEvidence(page, {
    path: "test-results/projects-configure-action.png",
    fullPage: true,
  });
});

test("marks a project whose folder is gone and locates it from Configure Project", async ({
  page,
}) => {
  await openWelcome(page);
  await page.evaluate(async () => {
    const { ensureDesktopBrowserMocks } = await import(
      "/src/renderer/dev/desktop-browser-mocks.ts"
    );
    ensureDesktopBrowserMocks();
    type Internals = {
      invoke: (command: string, args?: unknown, options?: unknown) => unknown;
    };
    const internals = (window as Window & { __TAURI_INTERNALS__: Internals })
      .__TAURI_INTERNALS__;
    const original = internals.invoke;
    const state = {
      missing: ["/tmp/papers/renamed-outside"],
      forced: [] as boolean[],
    };
    Object.assign(window, { __folderState: state });
    internals.invoke = async (command, args, options) => {
      const record = (args ?? {}) as Record<string, unknown>;
      if (command === "desktop:project:missing")
        return (record.paths as string[]).filter((folder) =>
          state.missing.includes(folder),
        );
      if (command === "plugin:dialog|open") return "/tmp/papers/new-place";
      if (command === "desktop:project:relocate") {
        state.forced.push(record.force === true);
        // The second try, after "Save Anyway", is forced and goes through.
        return { status: record.force === true ? "moved" : "mismatch" };
      }
      if (command === "desktop:storage:list") return { projects: [] };
      return original(command, args, options);
    };
    const { useProjectStore } = await import(
      "/src/renderer/stores/project-store.ts"
    );
    const store = useProjectStore.getState();
    store.addRecentProject("/tmp/papers/still-here");
    store.addRecentProject("/tmp/papers/renamed-outside", "author", "Thesis");
  });
  const gone = page.locator(
    '[data-project-path="/tmp/papers/renamed-outside"]',
  );
  const present = page.locator('[data-project-path="/tmp/papers/still-here"]');
  await expect(gone).toContainText("Folder not found");
  await expect(gone).toHaveAttribute("data-missing", "true");
  await expect(present).not.toContainText("Folder not found");
  // Only the label is highlighted; the Configure action looks like any other.
  const configureColor = (row: typeof gone) =>
    row
      .getByRole("button", { name: /^Configure / })
      .evaluate((button) => getComputedStyle(button).color);
  const notFoundColor = await gone
    .getByText("Folder not found")
    .evaluate((text) => getComputedStyle(text).color);
  expect(await configureColor(gone)).toBe(await configureColor(present));
  expect(await configureColor(gone)).not.toBe(notFoundColor);
  await saveEvidence(page, {
    path: "test-results/projects-folder-not-found.png",
    fullPage: true,
  });

  // Its title opens Configure Project instead of failing to open.
  await gone.getByRole("button", { name: "Thesis" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Configure Project" });
  // The missing folder is struck through, and Save waits until another folder
  // is chosen.
  const missingFolder = dialog.getByLabel("Folder", { exact: true });
  const choose = dialog.getByRole("button", { name: "Choose" });
  const save = dialog.getByRole("button", { name: "Save" });
  await expect(missingFolder).toHaveValue("/tmp/papers/renamed-outside");
  await expect(missingFolder).toHaveCSS("text-decoration-line", "line-through");
  await expect(dialog.getByText(/Folder not found/)).toHaveCount(0);
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Name", { exact: true }).press("Enter");
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(250);
  await saveEvidence(page, {
    path: "test-results/project-configure-missing.png",
    fullPage: true,
  });
  await choose.click();
  await expect(missingFolder).toHaveValue("/tmp/papers/new-place");
  await expect(missingFolder).toHaveCSS("text-decoration-line", "none");
  await expect(save).toBeEnabled();
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByRole("button", { name: "Save Anyway" }).click();
  await expect(dialog).toBeHidden();
  expect(
    await page.evaluate(
      () =>
        (window as Window & { __folderState?: { forced: boolean[] } })
          .__folderState?.forced,
    ),
  ).toEqual([false, true]);

  // The project keeps its name at the new folder and is no longer marked.
  const moved = page.locator('[data-project-path="/tmp/papers/new-place"]');
  await expect(moved).toContainText("Thesis");
  await expect(moved).not.toContainText("Folder not found");

  // The check runs again when the window regains focus.
  await page.evaluate(() => {
    (
      window as Window & { __folderState?: { missing: string[] } }
    ).__folderState!.missing.push("/tmp/papers/still-here");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(present).toContainText("Folder not found");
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
  await saveEvidence(page, {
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
