import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDocumentStore } from "@/stores/document-store";
import { MarkdownRenderer } from "./markdown-renderer";
import * as math from "./normalize-chat-math";

it("does not reparse unchanged responses on parent renders or text-file updates", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  const renders = vi.spyOn(math, "normalizeChatMath");
  const scan = vi.fn(() => "other" as const);
  const previousFiles = useDocumentStore.getState().files;
  useDocumentStore.setState({ files: [] });
  try {
    await act(async () =>
      root.render(<MarkdownRenderer content="Stable $x^2$" />),
    );
    const count = renders.mock.calls.length;
    await act(async () =>
      root.render(<MarkdownRenderer content="Stable $x^2$" />),
    );
    await act(async () =>
      useDocumentStore.setState({
        files: [
          {
            id: "a",
            name: "a.md",
            relativePath: "a.md",
            absolutePath: "/a.md",
            get type() {
              return scan();
            },
            content: "Changed editor text",
            isDirty: true,
          },
        ],
      }),
    );
    expect(scan).not.toHaveBeenCalled();
    expect(renders).toHaveBeenCalledTimes(count);
    await act(async () =>
      root.render(<MarkdownRenderer content="New $x^3$" />),
    );
    expect(renders).toHaveBeenCalledTimes(count + 1);
  } finally {
    await act(async () => root.unmount());
    renders.mockRestore();
    useDocumentStore.setState({ files: previousFiles });
  }
});

it("tracks only the matching relative image and falls back when renamed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const { files } = useDocumentStore.getState();
  const file = {
    id: "a",
    name: "plot.png",
    relativePath: "a b/plot.png",
    absolutePath: "/paper/plot.png",
    type: "image" as const,
    isDirty: false,
  };
  try {
    useDocumentStore.setState({ files: [file] });
    await act(async () =>
      root.render(
        <MarkdownRenderer content="![plot](./a%20b/plot.png?v=1) ![remote](https://example.com/plot.png)" />,
      ),
    );
    const src = (alt: string) =>
      host.querySelector(`img[alt="${alt}"]`)?.getAttribute("src");
    expect(src("plot")).toContain("asset://localhost/");
    expect(src("remote")).toBe("https://example.com/plot.png");
    await act(async () =>
      useDocumentStore.setState({
        files: [{ ...file, absolutePath: "/new/plot.png" }],
      }),
    );
    expect(src("plot")).toContain("/new/plot.png");
    await act(async () =>
      useDocumentStore.setState({
        files: [{ ...file, relativePath: "other.png" }],
      }),
    );
    expect(src("plot")).toBe("./a%20b/plot.png?v=1");
  } finally {
    act(() => root.unmount());
    useDocumentStore.setState({ files });
    vi.unstubAllGlobals();
  }
});
