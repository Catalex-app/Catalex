import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";
import { ReviewerTrace } from "./reviewer-trace";

it("renders the Trace summary and reveals wording evidence through the section button", async () => {
  const trace: TraceDisclosure = {
    statement: "Example disclosure.",
    overview: ["1 of 5", "3", "2 of 3", "8%"],
    word_count: "1 of 12 words",
    models: ["Example model"],
    requests: [["Suggest wording", 3]],
    stages: [
      {
        label: "Summary",
        first: "Reviewer",
        consultations: 3,
        wording: "2 of 3",
        word_count: "1 of 4 words",
        pending: 1,
        requests: [["Suggest wording", 3]],
        accepted: [
          {
            before: "It matters.",
            after: [
              ["Calibration ", true],
              ["matters.", false],
            ],
            rewritten: false,
          },
          {
            before: "It matters.",
            after: [["Uncertainty matters.", true]],
            rewritten: true,
          },
        ],
        declined: [],
      },
      {
        label: "Questions",
        first: "Unknown",
        consultations: 0,
        wording: "0 of 0",
        word_count: "0 of 8 words",
        pending: 0,
        requests: [],
        accepted: [],
        declined: [],
      },
      {
        label: "Feedback",
        first: "Not started",
        consultations: 0,
        wording: "0 of 0",
        word_count: "0 of 0 words",
        pending: 0,
        requests: [],
        accepted: [],
        declined: [],
      },
    ],
    earlier: null,
    scores: "No scores entered yet.",
    record: [],
    free_discussion:
      "Free discussion: 1 exchange · 1 before the first Summary draft",
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(<ReviewerTrace trace={trace} exportButton={null} />),
    );
    const strip = host.querySelector(
      '[aria-label="8 of 100 squares from accepted suggestions"]',
    )!;
    expect(strip.children).toHaveLength(100);
    expect(strip.querySelectorAll('[data-credited="true"]')).toHaveLength(8);
    expect(host.querySelector("article button")?.textContent).toBe("8%");
    expect(host.textContent).toContain("1 of 12 words still in the review");
    const facts = host.querySelector("dl")!;
    expect(
      [...facts.querySelectorAll("dd")].map((value) => value.textContent),
    ).toEqual(["1 of 5", "3", "Example model", "2 of 3"]);
    const statement = host.querySelector('[aria-label="Statement"]')!;
    expect(statement.querySelector("h2")?.textContent).toBe("Statement");
    const statementBlock = statement.querySelector("p")?.parentElement;
    expect(statementBlock?.classList.contains("bg-muted")).toBe(true);
    expect(statementBlock?.classList.contains("select-text")).toBe(true);
    expect(
      statement.querySelector("h2 + button")?.getAttribute("aria-label"),
    ).toBe("Copy statement");
    expect(host.querySelectorAll('[aria-label="Copy statement"]')).toHaveLength(
      1,
    );
    expect(host.textContent).toContain(trace.free_discussion);
    expect(
      host.querySelector('[aria-label="By section"]')?.textContent,
    ).not.toContain("Free discussion");
    const record = host.querySelector('[aria-label="Full record"]')!;
    expect(record.querySelector("h2")?.textContent).toBe("Full record");
    expect(record.querySelector(".bg-muted")?.textContent).toBe(
      "No exchanges recorded",
    );
    expect(record.querySelector("button")).toBeNull();
    const section = host.querySelector<HTMLLIElement>("ul > li")!;
    const trigger = section.querySelector("button")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.children).toHaveLength(4);
    const track = trigger.querySelector<HTMLElement>(
      '[aria-label="1 of 4 words from accepted suggestions"]',
    )!;
    const longest = host.querySelector<HTMLElement>(
      '[aria-label="0 of 8 words from accepted suggestions"]',
    )!;
    expect(track.nextElementSibling?.textContent).toBe("1 of 4 words");
    expect(track.nextElementSibling?.querySelector("strong")?.textContent).toBe(
      "1",
    );
    expect(track.style.width).toBe("50%");
    expect(longest.style.width).toBe("100%");
    expect(track.children).toHaveLength(1);
    const fill = track.firstElementChild as HTMLElement;
    expect(fill.style.width).toBe("25%");
    expect(fill.classList.contains("min-w-[3px]")).toBe(true);
    expect(fill.classList.contains("bg-violet-600")).toBe(true);
    expect(fill.classList.contains("dark:bg-violet-400")).toBe(true);
    const empty = host.querySelector(
      '[aria-label="0 of 0 words from accepted suggestions"]',
    )!;
    expect(empty.children).toHaveLength(0);
    expect(empty.classList.contains("sr-only")).toBe(true);
    expect(empty.nextElementSibling?.textContent).toBe("0 words");
    expect(section.querySelector("[data-slot=badge]")).toBeNull();
    expect(section.querySelector("mark")).toBeNull();
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const content = document.getElementById(
      trigger.getAttribute("aria-controls")!,
    )!;
    const pairs = [...content.querySelectorAll("[data-trace-pair]")];
    expect(
      pairs.map((pair) =>
        [...pair.querySelectorAll("blockquote > div")].map(
          (label) => label.textContent,
        ),
      ),
    ).toEqual([
      ["Reviewer's wording", "Accepted wording"],
      ["Reviewer's wording", "Accepted wording no longer in the text"],
    ]);
    expect(content.querySelector("mark")?.textContent).toBe("Calibration ");
    const chips = [...section.querySelectorAll('[data-slot="badge"]')];
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "Suggest wording · accepted",
      "Suggest wording · accepted, later rewritten",
      "Suggest wording · pending",
    ]);
    expect(chips[0].className).toContain("bg-violet-500/15");
    expect(chips[1].className).not.toContain("bg-violet-");
    expect(section.textContent).toContain(
      "Accepted wording no longer in the text",
    );
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(section.querySelector("mark")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
