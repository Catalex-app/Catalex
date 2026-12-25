// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { scrubVisualCloneIds } from "./visual-clone";

describe("scrubVisualCloneIds", () => {
  it("strips HTML ids and extra attributes while remapping internal SVG ids", () => {
    const host = document.createElement("div");
    host.id = "popup-root";
    host.setAttribute("role", "dialog");
    host.setAttribute("data-slot", "popup");
    host.innerHTML = `
      <button id="provider-btn" aria-describedby="tip-1">
        <svg id="outer-svg" viewBox="0 0 24 24">
          <mask id="agy-mask"><path d="M0 0h24v24H0z" /></mask>
          <g mask="url(#agy-mask)">
            <g filter="url(#agy-blur)"><rect width="24" height="24" /></g>
          </g>
          <defs>
            <filter id="agy-blur"><feGaussianBlur stdDeviation="2" /></filter>
            <linearGradient id="grad-1"><stop offset="0%" /></linearGradient>
          </defs>
          <path fill="url('#grad-1')" />
          <path mask="url( #agy-mask )" style="stroke:URL(#grad-1)" />
          <use href="#agy-mask" />
        </svg>
      </button>
    `;

    const cloneA = host.cloneNode(true) as HTMLDivElement;
    const cloneB = host.cloneNode(true) as HTMLDivElement;
    scrubVisualCloneIds(cloneA, ["role", "aria-describedby", "data-slot"]);
    scrubVisualCloneIds(cloneB, ["role", "aria-describedby", "data-slot"]);

    expect(cloneA.getAttribute("id")).toBeNull();
    expect(cloneA.getAttribute("role")).toBeNull();
    expect(cloneA.getAttribute("data-slot")).toBeNull();
    expect(cloneA.querySelector("button")?.getAttribute("id")).toBeNull();
    expect(
      cloneA.querySelector("button")?.getAttribute("aria-describedby"),
    ).toBeNull();
    expect(cloneA.querySelector("svg")?.getAttribute("id")).toBeNull();

    const maskA = cloneA.querySelector("mask")?.getAttribute("id");
    const blurA = cloneA.querySelector("filter")?.getAttribute("id");
    const gradA = cloneA.querySelector("linearGradient")?.getAttribute("id");
    const maskB = cloneB.querySelector("mask")?.getAttribute("id");

    expect(maskA).toBeTruthy();
    expect(maskA).not.toBe("agy-mask");
    expect(maskA).not.toBe(maskB);
    expect(blurA).toBeTruthy();
    expect(gradA).toBeTruthy();

    expect(cloneA.querySelector("g[mask]")?.getAttribute("mask")).toBe(
      `url(#${maskA})`,
    );
    expect(cloneA.querySelector("g[filter]")?.getAttribute("filter")).toBe(
      `url(#${blurA})`,
    );
    expect(cloneA.querySelector("path[fill]")?.getAttribute("fill")).toBe(
      `url('#${gradA}')`,
    );
    expect(cloneA.querySelector("path[mask]")?.getAttribute("mask")).toBe(
      `url(#${maskA})`,
    );
    expect(cloneA.querySelector("path[mask]")?.getAttribute("style")).toBe(
      `stroke:url(#${gradA})`,
    );
    expect(cloneA.querySelector("use")?.getAttribute("href")).toBe(`#${maskA}`);
  });
});
