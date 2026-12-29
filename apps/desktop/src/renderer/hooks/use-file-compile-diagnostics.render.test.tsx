import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  useDocumentStore,
  resolveTexRoot,
  type ProjectFile,
} from "@/stores/document-store";
import { useFileCompileDiagnostics } from "./use-file-compile-diagnostics";

vi.mock("@/stores/document-store", async () => {
  const { create } = await import("zustand");
  return {
    useDocumentStore: create(() => ({
      files: [],
      compileErrorCache: new Map(),
      compileDiagnosticsCache: new Map(),
      cursorPosition: 0,
    })),
    resolveTexRoot: vi.fn(
      (id, files) =>
        files.find((file: ProjectFile) => file.id === id)?.content || id,
    ),
  };
});

it("reuses root checks on cursor updates and immediately picks up edited roots and diagnostics", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const child = {
    id: "child.tex",
    relativePath: "child.tex",
    content: "a.tex",
  } as ProjectFile;
  const warning = (message: string) => ({
    severity: "warning" as const,
    message,
    file: "child.tex",
  });
  useDocumentStore.setState({
    files: [child],
    compileErrorCache: new Map(),
    compileDiagnosticsCache: new Map([
      ["a.tex", [warning("A")]],
      ["b.tex", [warning("B")]],
    ]),
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  function Probe() {
    const diagnostics = useFileCompileDiagnostics("child.tex");
    return <span>{diagnostics.map((item) => item.message).join(",")}</span>;
  }
  try {
    act(() => root.render(<Probe />));
    expect(host.textContent).toBe("A");
    vi.mocked(resolveTexRoot).mockClear();
    act(() => useDocumentStore.setState({ cursorPosition: 1 }));
    act(() => useDocumentStore.setState({ cursorPosition: 2 }));
    expect(resolveTexRoot).not.toHaveBeenCalled();
    act(() =>
      useDocumentStore.setState({ files: [{ ...child, content: "b.tex" }] }),
    );
    expect(host.textContent).toBe("B");
    expect(resolveTexRoot).toHaveBeenCalledTimes(1);
    act(() =>
      useDocumentStore.setState({
        compileDiagnosticsCache: new Map([
          ["b.tex", [warning("New diagnostic")]],
        ]),
      }),
    );
    expect(host.textContent).toBe("New diagnostic");
    expect(resolveTexRoot).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("skips empty caches and shares path checks across rows and body edits", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const readPath = vi.fn(() => "a.tex");
  const file = (content: string) =>
    ({
      id: "a.tex",
      get relativePath() {
        return readPath();
      },
      content,
    }) as ProjectFile;
  const host = document.createElement("div");
  const root = createRoot(host);
  const renders = vi.fn();
  function Probe() {
    const a = useFileCompileDiagnostics("a.tex");
    const b = useFileCompileDiagnostics("b.tex");
    renders(a, b);
    return (
      <span>
        {a[0]?.message}/{b[0]?.message}
      </span>
    );
  }
  useDocumentStore.setState({
    files: [file("")],
    compileErrorCache: new Map(),
    compileDiagnosticsCache: new Map(),
  });
  vi.mocked(resolveTexRoot).mockClear();
  try {
    act(() => root.render(<Probe />));
    act(() => useDocumentStore.setState({ files: [file("a.tex")] }));
    expect(resolveTexRoot).not.toHaveBeenCalled();
    expect(readPath).not.toHaveBeenCalled();
    expect(renders.mock.calls[0][0]).toBe(renders.mock.calls[0][1]);
    act(() =>
      useDocumentStore.setState({
        compileErrorCache: new Map([
          ["a.tex", "A"],
          ["b.tex", "B"],
        ]),
      }),
    );
    expect(host.textContent).toBe("A/B");
    act(() =>
      useDocumentStore.setState({
        compileDiagnosticsCache: new Map([
          ["b.tex", [{ severity: "warning", message: "General" }]],
        ]),
      }),
    );
    expect(host.textContent).toBe("A/General");
    renders.mockClear();
    readPath.mockClear();
    act(() => useDocumentStore.setState({ files: [file("")] }));
    expect(readPath).toHaveBeenCalledTimes(1);
    expect(renders).not.toHaveBeenCalled();
    act(() => useDocumentStore.setState({ files: [file("b.tex")] }));
    expect(host.textContent).toBe("/General");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
