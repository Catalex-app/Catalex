import { afterEach, expect, test } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PromptLibraryFiles } from "./prompt-library";
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prompt-library-"));
  directories.push(directory);
  return directory;
}
test("imports author order and toggles once, isolates modes, and retains concurrent changes across restart", async () => {
  const directory = await fixture();
  let migrations = 0;
  const store = new PromptLibraryFiles(
    directory,
    async () => {
      migrations++;
      return [
        {
          id: "tighten-layout",
          title: "Tighten layout",
          prompt: "Legacy text",
          enabled: false,
        },
      ];
    },
    () => {},
  );
  const author = await store.request("author");
  expect(author.prompts[0]).toMatchObject({
    id: "tighten-layout",
    enabled: false,
  });
  await Promise.all([
    store.request("author", { id: "improve-writing", enabled: false }),
    store.request("author", { id: "fix-issues", enabled: false }),
    store.request("reviewer", { id: "reviewer.rewrite", enabled: false }),
  ]);
  const restarted = new PromptLibraryFiles(
    directory,
    async () => {
      throw new Error("Must not migrate twice");
    },
    () => {},
  );
  const saved = await restarted.request("author");
  expect(
    saved.prompts.filter((item) => !item.enabled).map((item) => item.id),
  ).toEqual(["tighten-layout", "improve-writing", "fix-issues"]);
  const reviewer = await restarted.request("reviewer");
  expect(
    reviewer.prompts.find((item) => item.id === "reviewer.rewrite")?.enabled,
  ).toBe(false);
  expect(
    reviewer.prompts.every((item) => item.id.startsWith("reviewer.")),
  ).toBe(true);
  expect(migrations).toBe(1);
});
test("keeps broken and newer files intact and rejects arbitrary paths and actions", async () => {
  const directory = await fixture();
  const store = new PromptLibraryFiles(
    directory,
    async () => undefined,
    () => {},
  );
  const file = path.join(directory, "reviewer-prompts.json");
  await writeFile(file, "{broken");
  await expect(store.request("reviewer")).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("{broken");
  await writeFile(file, JSON.stringify({ version: 2, prompts: [] }));
  await expect(store.request("reviewer")).rejects.toThrow("Unsupported");
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      prompts: [
        { id: "reviewer.summary.check", enabled: true },
        { id: "reviewer.retry", enabled: true },
        {
          id: "reviewer.feedback",
          action: "rewrite",
          stages: ["review"],
          enabled: false,
        },
      ],
    }),
  );
  const snapshot = await store.request("reviewer");
  expect(snapshot.prompts.map(({ id }) => id)).toEqual([
    "reviewer.feedback",
    "reviewer.explain-passage",
    "reviewer.background",
    "reviewer.find-in-paper",
    "reviewer.rewrite",
  ]);
  expect(snapshot.prompts[0]).toMatchObject({
    action: "feedback",
    stages: [
      "summary",
      "strongPoints",
      "weakPoints",
      "questions",
      "feedback",
      "otherComments",
    ],
    enabled: false,
  });
  // @ts-expect-error untrusted IPC input
  await expect(store.request("../../outside")).rejects.toThrow(
    "Invalid prompt mode",
  );
  await expect(
    store.request("reviewer", { id: "unknown", enabled: true }),
  ).rejects.toThrow("Unknown prompt");
});
