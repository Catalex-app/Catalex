import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { exists, readTextFile, stat } from "@/lib/desktop/fs";
import { MAX_TEXT_FILE_BYTES } from "@/lib/project-files";
import { useDocumentStore, type ProjectFile } from "@/stores/document-store";

vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));

const MiB = 1024 * 1024;
const oversized = MAX_TEXT_FILE_BYTES + 1;

function openFile(size: number, overrides: Partial<ProjectFile> = {}) {
  const name = `main.${overrides.type ?? "tex"}`;
  vi.mocked(stat).mockResolvedValue({
    isFile: true,
    isDirectory: false,
    isSymlink: false,
    mtime: null,
    size,
  });
  useDocumentStore.setState({
    projectRoot: "/project",
    openFileIds: [name],
    activeFileId: name,
    files: [
      {
        id: name,
        name,
        relativePath: name,
        absolutePath: `/project/${name}`,
        type: "tex",
        isDirty: false,
        fileSize: 9 * MiB,
        ...overrides,
      },
    ],
  });
  return async () => {
    await useDocumentStore.getState().refreshExternalFiles([name]);
    return useDocumentStore.getState().files[0];
  };
}

describe("external editor size changes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exists).mockResolvedValue(true);
  });

  it("unloads clean text that grows beyond the editor limit", async () => {
    const refresh = openFile(oversized, {
      content: "old",
      diskContent: "old",
      fileSize: 3,
    });
    expect(await refresh()).toMatchObject({
      fileSize: oversized,
      content: undefined,
      diskContent: undefined,
      externalChange: undefined,
    });
    expect(readTextFile).not.toHaveBeenCalled();
  });

  it("keeps unsaved text and warns only once on growth", async () => {
    const refresh = openFile(oversized, {
      content: "edited",
      diskContent: "old",
      isDirty: true,
      fileSize: 3,
    });
    await refresh();
    expect(await refresh()).toMatchObject({
      content: "edited",
      diskContent: "old",
      isDirty: true,
      fileSize: oversized,
    });
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it("reloads a shrunken TeX file with its original disk line endings", async () => {
    const refresh = openFile(20 * 1024);
    vi.mocked(readTextFile).mockResolvedValue("new\r\n");
    expect(await refresh()).toMatchObject({
      fileSize: 20 * 1024,
      content: "new\n",
      diskContent: "new\r\n",
      isDirty: false,
    });
  });

  it("keeps a shrunken CSV lazy but makes it eligible for Open Anyway", async () => {
    const refresh = openFile(2 * MiB, { type: "csv" });
    const file = await refresh();
    expect(file.fileSize).toBe(2 * MiB);
    expect(file.content).toBeUndefined();
    expect(readTextFile).not.toHaveBeenCalled();
  });
});
