import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  changePromptCatalog,
  normalizePromptLibrary,
  resolvePromptCatalog,
  type PromptCatalogChange,
  type PromptCatalogSnapshot,
  type PromptMode,
} from "../prompt-library";

/** One host writer serializes changes from every window and both modes. */
export class PromptLibraryFiles {
  private queue: Promise<unknown> = Promise.resolve();
  private revision = 0;
  constructor(
    private directory: string,
    private readLegacyAuthor: () => Promise<unknown>,
    private publish: (snapshot: PromptCatalogSnapshot) => void,
  ) {}

  request(
    mode: PromptMode,
    change?: PromptCatalogChange,
  ): Promise<PromptCatalogSnapshot> {
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        if (mode !== "author" && mode !== "reviewer")
          throw new Error("Invalid prompt mode.");
        const filename = path.join(this.directory, `${mode}-prompts.json`);
        let saved: unknown;
        let missing = false;
        try {
          const file = JSON.parse(await readFile(filename, "utf8"));
          if (file.version !== 1 || !Array.isArray(file.prompts))
            throw new Error("Unsupported prompt library format.");
          saved = file.prompts;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          missing = true;
          saved =
            mode === "author"
              ? normalizePromptLibrary(await this.readLegacyAuthor())
              : undefined;
        }
        let prompts = resolvePromptCatalog(mode, saved);
        if (change) prompts = changePromptCatalog(prompts, change);
        if (missing || change) {
          await mkdir(this.directory, { recursive: true });
          const temporary = `${filename}.tmp`;
          await writeFile(
            temporary,
            `${JSON.stringify({ version: 1, prompts }, null, 2)}\n`,
            { mode: 0o600 },
          );
          await rename(temporary, filename);
        }
        const snapshot = { mode, prompts, revision: ++this.revision };
        this.publish(snapshot);
        return snapshot;
      });
    this.queue = task;
    return task;
  }
}
