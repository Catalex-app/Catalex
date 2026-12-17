import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  expect,
  examplePdf,
  invoke,
  openProject,
  reopen,
  runPackaged,
} from "./packaged-harness.mjs";

await runPackaged("reviewer-stage", async ({ root, profile, launch, quit }) => {
  const source = path.join(root, "Submitted paper");
  const paper = path.join(source, "paper.pdf");
  const original = await fs.readFile(examplePdf);
  const summary = "The paper reports a replication study.";
  const reason = "The controls support the conclusion.";
  await fs.mkdir(source);
  await fs.writeFile(paper, original, { mode: 0o444 });
  await fs.chmod(source, 0o555);
  const checkSource = async () => {
    assert.deepEqual(await fs.readdir(source), ["paper.pdf"]);
    assert.deepEqual(await fs.readFile(paper), original);
  };
  try {
    const session = await launch();
    const { app, page } = session;
    await openProject(session, source, "reviewer");
    await page
      .getByRole("button", { name: "Start Review", exact: true })
      .click();
    const context = await invoke(page, "desktop:reviewer:context");
    const { project, agentProjectRoot } = context;
    const expectedReviewId = project.review.id;
    assert.equal(project.role, "reviewer");
    assert.equal(context.projectRoot, source);
    assert.equal(
      agentProjectRoot,
      path.join(
        profile,
        "data",
        "projects",
        project.id,
        "reviews",
        expectedReviewId,
        "project",
      ),
    );
    assert.deepEqual(project.reviewFiles.paths, ["paper.pdf"]);
    await assert.rejects(
      invoke(page, "export_markdown_pdf_native", {
        filePath: path.join(source, "review.pdf"),
      }),
      /Source editing is unavailable/,
    );
    const load = (page) =>
      invoke(page, "reviewer_workflow_load", { expectedReviewId });
    const editor = (page) =>
      page.getByRole("textbox", { name: "Review point", exact: true });
    await editor(page).fill(summary);
    await expect
      .poll(
        async () =>
          (await load(page)).steps.find(({ id }) => id === "summary").text,
      )
      .toBe(summary);
    const step = (page, name) =>
      page
        .getByRole("navigation", { name: "Review steps" })
        .getByRole("button", { name, exact: true });
    await step(page, "Assessment").click();
    const overall = page.getByRole("group", {
      name: "Overall Assessment",
      exact: true,
    });
    await overall.getByRole("slider").press("End");
    await overall.getByRole("button", { name: "Add justification" }).click();
    const justification = (page) =>
      page.getByRole("textbox", { name: "Overall Assessment justification" });
    await justification(page).fill(reason);
    const scores = [{ dimensionId: "overall", value: 10, rationale: reason }];
    await expect
      .poll(async () => (await load(page)).assessment)
      .toMatchObject(scores);
    await checkSource();
    await quit(app);
    assert.equal(
      await fs.readFile(path.join(agentProjectRoot, "summary.md"), "utf8"),
      summary,
    );

    const restored = await launch();
    await reopen(restored.page, source);
    await restored.page.getByTestId("reviewer-project").waitFor();
    const current = await invoke(restored.page, "desktop:reviewer:context");
    assert.equal(current.project.review.id, expectedReviewId);
    assert.equal(current.project.id, project.id);
    assert.deepEqual((await load(restored.page)).assessment, scores);
    await step(restored.page, "Assessment").click();
    await restored.page
      .getByRole("button", { name: reason, exact: true })
      .click();
    await expect(justification(restored.page)).toHaveValue(reason);
    await step(restored.page, "Summary").click();
    await expect(editor(restored.page)).toHaveText(summary);
    await quit(restored.app);
    await checkSource();
  } finally {
    await fs.chmod(source, 0o755);
  }
});
