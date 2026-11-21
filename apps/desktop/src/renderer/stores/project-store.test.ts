import { describe, it, expect, beforeEach } from "vitest";
import { useProjectStore } from "@/stores/project-store";

describe("useProjectStore", () => {
  it("reuses a legacy author entry and persists its explicit role without touching the reviewer", () => {
    useProjectStore.setState({
      recentProjects: [
        {
          path: "/paper",
          name: "Legacy",
          lastOpened: 1,
          lastActiveFile: "main.tex",
        },
        {
          path: "/paper",
          name: "Review",
          lastOpened: 2,
          role: "reviewer",
          lastActiveFile: "paper.pdf",
        },
      ],
    });
    useProjectStore.getState().addRecentProject("/paper", "author");
    expect(useProjectStore.getState().recentProjects).toMatchObject([
      { path: "/paper", role: "author", lastActiveFile: "main.tex" },
      { path: "/paper", role: "reviewer", lastActiveFile: "paper.pdf" },
    ]);
    expect(
      JSON.parse(localStorage.getItem("catalex-projects")!).state
        .recentProjects[0].role,
    ).toBe("author");
  });

  it("rejects invalid roles without changing recent projects", () => {
    expect(() =>
      useProjectStore.getState().addRecentProject("/paper", "invalid" as never),
    ).toThrow("Unknown project role");
    expect(useProjectStore.getState().recentProjects).toEqual([]);
  });
  it("retains legacy author entries and separate reviewer recents across hydration", async () => {
    const store = useProjectStore.getState();
    store.addRecentProject("/paper");
    store.setRecentProjectLastActiveFile("/paper", "main.tex");
    store.addRecentProject("/paper", "reviewer");
    store.setRecentProjectLastActiveFile("/paper", "paper.pdf", "reviewer");
    const saved = localStorage.getItem("catalex-projects")!;
    useProjectStore.setState({ recentProjects: [] });
    localStorage.setItem("catalex-projects", saved);
    await useProjectStore.persist.rehydrate();
    expect(
      useProjectStore
        .getState()
        .recentProjects.map((entry) => [
          entry.role ?? "author",
          entry.lastActiveFile,
        ]),
    ).toEqual([
      ["reviewer", "paper.pdf"],
      ["author", "main.tex"],
    ]);
    store.removeRecentProject("/paper", "reviewer");
    expect(useProjectStore.getState().recentProjects).toMatchObject([
      { path: "/paper", lastActiveFile: "main.tex" },
    ]);
  });
  beforeEach(() => {
    // Reset the store between tests
    useProjectStore.setState({
      latexOptionsByProject: {},
      recentProjects: [],
      recentFilesByProject: {},
      sidebarWidthsByProject: {},
      lastProjectFolder: null,
    });
  });

  it("keeps five stable recent-file rows and evicts by usage rather than row position", () => {
    const select = useProjectStore.getState().recordRecentFileSelection;
    const files = ["A", "B", "C", "D", "E", "F", "G"];
    for (const id of ["A", "B", "C", "D", "E", "A", "C", "F"])
      select("/a", id, files);
    expect(useProjectStore.getState().recentFilesByProject["/a"]).toEqual({
      recent: ["F", "C", "A", "E", "D"],
      order: ["A", "C", "D", "E", "F"],
    });
    select("/a", "C", files);
    expect(useProjectStore.getState().recentFilesByProject["/a"].order).toEqual(
      ["A", "C", "D", "E", "F"],
    );
    select("/a", "G", files);
    expect(useProjectStore.getState().recentFilesByProject["/a"].order).toEqual(
      ["A", "C", "E", "F", "G"],
    );
  });

  it("isolates project histories, drops missing files, and rehydrates both orders", async () => {
    const select = useProjectStore.getState().recordRecentFileSelection;
    for (const id of ["A", "B", "C", "D", "E"])
      select("/a", id, ["A", "B", "C", "D", "E"]);
    select("/b", "A", ["A"]);
    select("/a", "F", ["A", "B", "C", "D", "F"]);
    select("/a", "missing", ["A", "B", "C", "D", "F"]);
    const histories = useProjectStore.getState().recentFilesByProject;
    expect(histories["/a"].order).toEqual(["A", "B", "C", "D", "F"]);
    expect(histories["/b"].order).toEqual(["A"]);
    const saved = localStorage.getItem("catalex-projects")!;
    useProjectStore.setState({ recentFilesByProject: {} });
    localStorage.setItem("catalex-projects", saved);
    await useProjectStore.persist.rehydrate();
    expect(useProjectStore.getState().recentFilesByProject).toEqual(histories);
  });

  it("persists sidebar widths per project and resets only the requested project", async () => {
    const store = useProjectStore.getState();
    store.setProjectSidebarWidth("/a", 210);
    store.setProjectSidebarWidth("/b", 380);
    const saved = localStorage.getItem("catalex-projects")!;
    useProjectStore.setState({ sidebarWidthsByProject: {} }, false);
    // Rehydrate the actual persisted snapshot as a fresh window would.
    localStorage.setItem("catalex-projects", saved);
    await useProjectStore.persist.rehydrate();
    expect(useProjectStore.getState().sidebarWidthsByProject).toEqual({
      "/a": 210,
      "/b": 380,
    });
    store.setProjectSidebarWidth("/a", null);
    expect(useProjectStore.getState().sidebarWidthsByProject).toEqual({
      "/b": 380,
    });
    store.setProjectSidebarWidth("/b", Number.NaN);
    expect(useProjectStore.getState().sidebarWidthsByProject["/b"]).toBe(380);
    store.setProjectSidebarWidth("/b", 1000);
    expect(useProjectStore.getState().sidebarWidthsByProject["/b"]).toBe(420);
    store.setProjectSidebarWidth("/b", 100);
    expect(useProjectStore.getState().sidebarWidthsByProject["/b"]).toBe(200);
  });

  describe("addRecentProject", () => {
    it("adds a project with extracted name", () => {
      useProjectStore.getState().addRecentProject("/Users/dev/my-thesis");
      const { recentProjects } = useProjectStore.getState();
      expect(recentProjects).toHaveLength(1);
      expect(recentProjects[0].path).toBe("/Users/dev/my-thesis");
      expect(recentProjects[0].name).toBe("my-thesis");
    });

    it("keeps a chosen display name until another one is given", () => {
      const store = useProjectStore.getState();
      store.addRecentProject("/Users/dev/my-thesis", "author", " Thesis ");
      store.addRecentProject("/Users/dev/my-thesis", "reviewer");
      store.addRecentProject("/Users/dev/my-thesis");
      const names = () =>
        useProjectStore
          .getState()
          .recentProjects.map((project) => [project.role, project.name]);
      expect(names()).toEqual([
        ["author", "Thesis"],
        ["reviewer", "my-thesis"],
      ]);
      store.addRecentProject("/Users/dev/my-thesis", "author", "Final");
      expect(names()[0]).toEqual(["author", "Final"]);
    });

    it("renames one role's project without reordering or touching the other", () => {
      const store = useProjectStore.getState();
      store.addRecentProject("/Users/dev/my-thesis", "author");
      store.addRecentProject("/Users/dev/my-thesis", "reviewer");
      store.addRecentProject("/Users/dev/other");
      store.renameRecentProject("/Users/dev/my-thesis", "author", " Thesis ");
      const names = () =>
        useProjectStore
          .getState()
          .recentProjects.map((project) => [project.role, project.name]);
      expect(names()).toEqual([
        ["author", "other"],
        ["reviewer", "my-thesis"],
        ["author", "Thesis"],
      ]);
      // Opening it again keeps the alias; an empty name is the folder's name.
      store.addRecentProject("/Users/dev/my-thesis", "author");
      expect(names()[0]).toEqual(["author", "Thesis"]);
      store.renameRecentProject("/Users/dev/my-thesis", "author", "  ");
      expect(names()[0]).toEqual(["author", "my-thesis"]);
    });

    it("moves one role's project to another folder with its settings", () => {
      const store = useProjectStore.getState();
      store.addRecentProject("/old", "reviewer");
      store.addRecentProject("/old", "author", "Thesis");
      store.setRecentProjectLastActiveFile("/old", "main.tex");
      store.setLatexProjectOptions("/old", {
        rootFolder: "paper",
        mainFile: "paper/main.tex",
      });
      store.setProjectSidebarWidth("/old", 300);
      store.relocateRecentProject("/old", "author", "/new");
      const state = useProjectStore.getState();
      expect(
        state.recentProjects.map(({ path, role, name, lastActiveFile }) => [
          path,
          role,
          name,
          lastActiveFile,
        ]),
      ).toEqual([
        ["/new", "author", "Thesis", "main.tex"],
        ["/old", "reviewer", "old", undefined],
      ]);
      // Copied, not moved: the Reviewer project still uses the old folder.
      expect(state.latexOptionsByProject["/new"]).toEqual(
        state.latexOptionsByProject["/old"],
      );
      expect(state.sidebarWidthsByProject).toMatchObject({
        "/old": 300,
        "/new": 300,
      });
    });

    it("moves duplicate to front and deduplicates", () => {
      const store = useProjectStore.getState();
      store.addRecentProject("/a");
      store.addRecentProject("/b");
      store.addRecentProject("/a");
      const { recentProjects } = useProjectStore.getState();
      expect(recentProjects).toHaveLength(2);
      expect(recentProjects[0].path).toBe("/a");
      expect(recentProjects[1].path).toBe("/b");
    });

    it("preserves lastActiveFile when re-adding an existing project", () => {
      const store = useProjectStore.getState();
      store.addRecentProject("/a");
      store.setRecentProjectLastActiveFile("/a", "src/main.tex");
      store.addRecentProject("/a");
      expect(useProjectStore.getState().recentProjects[0].lastActiveFile).toBe(
        "src/main.tex",
      );
    });

    it("keeps every project until it is removed", () => {
      const store = useProjectStore.getState();
      for (let i = 0; i < 12; i++) {
        store.addRecentProject(`/project-${i}`);
      }
      const { recentProjects } = useProjectStore.getState();
      expect(recentProjects).toHaveLength(12);
      // Most recent should be first
      expect(recentProjects[0].path).toBe("/project-11");
    });

    it("extracts name from path correctly", () => {
      useProjectStore.getState().addRecentProject("/a/b/c/deep-folder");
      expect(useProjectStore.getState().recentProjects[0].name).toBe(
        "deep-folder",
      );
    });

    it("uses full path as name if no segments", () => {
      useProjectStore.getState().addRecentProject("standalone");
      expect(useProjectStore.getState().recentProjects[0].name).toBe(
        "standalone",
      );
    });
  });

  describe("removeRecentProject", () => {
    it("removes a project by path", () => {
      const store = useProjectStore.getState();
      store.addRecentProject("/a");
      store.addRecentProject("/b");
      store.removeRecentProject("/a");
      const { recentProjects } = useProjectStore.getState();
      expect(recentProjects).toHaveLength(1);
      expect(recentProjects[0].path).toBe("/b");
    });
  });

  describe("setRecentProjectLastActiveFile", () => {
    it("updates only the matching project", () => {
      const store = useProjectStore.getState();
      store.addRecentProject("/a");
      store.addRecentProject("/b");
      store.setRecentProjectLastActiveFile("/b", "notes.tex");
      const { recentProjects } = useProjectStore.getState();
      const a = recentProjects.find((p) => p.path === "/a");
      const b = recentProjects.find((p) => p.path === "/b");
      expect(a?.lastActiveFile).toBeUndefined();
      expect(b?.lastActiveFile).toBe("notes.tex");
    });
  });
});

it("saves independent LaTeX choices across rehydration and rejects paths outside the project", async () => {
  const set = useProjectStore.getState().setLatexProjectOptions;
  set("/a", { rootFolder: "paper", mainFile: "paper/article.tex" });
  set("/b", { rootFolder: "", mainFile: null });
  const choices = useProjectStore.getState().latexOptionsByProject;
  for (const rootFolder of [
    "../outside",
    "/tmp",
    "paper/../other",
    ".hidden",
    "paper//other",
  ]) {
    set("/a", { rootFolder, mainFile: null });
    expect(useProjectStore.getState().latexOptionsByProject).toEqual(choices);
  }
  const saved = localStorage.getItem("catalex-projects")!;
  useProjectStore.setState({ latexOptionsByProject: {} });
  localStorage.setItem("catalex-projects", saved);
  await useProjectStore.persist.rehydrate();
  expect(useProjectStore.getState().latexOptionsByProject).toEqual(choices);
});
