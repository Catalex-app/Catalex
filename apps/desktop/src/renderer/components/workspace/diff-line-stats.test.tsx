import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DiffLineStats } from "./diff-line-stats";

it("leaves no space for missing or nonpositive counts", () => {
  expect(renderToStaticMarkup(<DiffLineStats />)).toBe("");
  expect(renderToStaticMarkup(<DiffLineStats added={0} deleted={0} />)).toBe(
    "",
  );
  expect(renderToStaticMarkup(<DiffLineStats added={-1} />)).toBe("");
});

it("shows only the changed side and uses a true minus for deletions", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<DiffLineStats added={5} />);
  expect(host.textContent).toBe("+5");
  host.innerHTML = renderToStaticMarkup(<DiffLineStats deleted={4} />);
  expect(host.textContent).toBe("−4");
});

it("groups both counts with the caller's typography and theme colors", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <DiffLineStats added={5} deleted={4} className="font-mono" />,
  );
  const group = host.querySelector(".font-mono")!;
  const [added, deleted] = group.children;
  expect(added.textContent).toBe("+5");
  expect(added.className).toContain("text-emerald-600 dark:text-[#7cc67f]");
  expect(deleted.textContent).toBe("−4");
  expect(deleted.className).toContain("text-red-600 dark:text-[#f6908d]");
});
