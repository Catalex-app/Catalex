import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProviderIcon } from "./provider-icon";

describe("ProviderIcon", () => {
  it.each([
    "codex",
    "claude",
    "antigravity",
    "pi",
  ] as const)("renders a decorative SVG for %s", (provider) => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <ProviderIcon provider={provider} />,
    );
    const icon = container.querySelector(
      `svg[data-provider-icon="${provider}"]`,
    )!;
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.getAttribute("viewBox")).toBeTruthy();
    expect(icon.querySelector("path[d]")).not.toBeNull();
  });

  it("keeps each Antigravity mask and color filter local to its icon", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <>
        <ProviderIcon provider="antigravity" />
        <ProviderIcon provider="antigravity" />
      </>,
    );
    const seen = new Set<string>();
    const icons = container.querySelectorAll("svg");
    expect(icons).toHaveLength(2);
    for (const svg of Array.from(icons)) {
      const ids = Array.from(svg.querySelectorAll("[id]"), (node) => node.id);
      expect(ids.length).toBeGreaterThan(1);
      for (const id of ids) {
        expect(seen.has(id)).toBe(false);
        seen.add(id);
      }
      const references = Array.from(
        svg.outerHTML.matchAll(/url\(#([^)]+)\)/g),
        (match) => match[1],
      );
      expect(references.sort()).toEqual(ids.sort());
    }
  });
});
