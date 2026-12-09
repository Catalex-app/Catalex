import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";
import { ReviewerTrace } from "./reviewer-trace";

it("renders retained wording, stage chat counts and the saved exchange record", async () => {
  const trace: TraceDisclosure = {
    statement:
      "I accepted 3 of 4 recorded wording suggestions. 2 of 7 words in the current text come from accepted suggestions (about 29%).",
    overview: ["3 of 5", "1", "3 of 4", "29%"],
    word_count: "2 of 7 words",
    models: ["Example model"],
    stages: [
      {
        label: "Summary",
        first: "Reviewer",
        chats: 1,
        consultations: 1,
        models: ["Example model"],
        wording: "2 of 2",
        word_count: "2 of 3 words",
        accepted: [
          {
            before: "Method.",
            after: [
              ["Method ", false],
              ["clear clear.", true],
            ],
            rewritten: false,
          },
          {
            before: "Method clear clear.",
            after: [["Method clear clear.", false]],
            rewritten: false,
          },
        ],
        declined: [],
      },
      {
        label: "Weak Points",
        first: "Reviewer",
        chats: 0,
        consultations: 0,
        models: [],
        wording: "1 of 1",
        word_count: "0 of 2 words",
        accepted: [
          {
            before: "Scope limited.",
            after: [
              ["Scope limited ", false],
              ["calibration.", true],
            ],
            rewritten: true,
            from_free_discussion: true,
          },
        ],
        declined: [],
      },
      {
        label: "Questions",
        first: "Unknown",
        chats: 0,
        consultations: 0,
        models: [],
        wording: "0 of 1",
        word_count: "0 of 2 words",
        pending: true,
        accepted: [],
        declined: [
          {
            before: "Why later?",
            after: [["Why now?", false]],
            rewritten: false,
          },
        ],
      },
    ],
    scores: "No scores entered yet.",
    record: [
      ["Summary · Chat 1", "Reviewer\nCheck my draft.", "Assistant\nClear."],
    ],
    free_discussion: "Free Discussion: 0 chats · 0 exchanges",
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(<ReviewerTrace trace={trace} headerCommands={null} />),
    );
    const facts = host.querySelector("dl")!;
    expect(
      [...facts.querySelectorAll("dd")].map((value) => value.textContent),
    ).toEqual(["3 of 5", "1", "Example model", "3 of 4"]);
    const strip = host.querySelector(
      '[aria-label="29 of 100 squares from accepted suggestions"]',
    )!;
    expect(strip.children).toHaveLength(100);
    expect(strip.querySelectorAll('[data-credited="true"]')).toHaveLength(29);
    expect(host.textContent).toContain("2 of 7 words still in the review");
    expect(
      host.querySelector('[aria-label="Statement"]')?.textContent,
    ).toContain(trace.statement);
    expect(
      host.querySelector(`[aria-label="${trace.free_discussion}"]`)
        ?.textContent,
    ).toBe("Free Discussion0 chats · 0 exchanges");
    const section = host.querySelector<HTMLLIElement>("ul > li:nth-child(2)")!;
    const trigger = section.querySelector("button")!;
    expect(trigger.textContent).toContain("1 chat · 1 exchange");
    const bar = trigger.querySelector<HTMLElement>(
      '[aria-label="2 of 3 words from accepted suggestions"]',
    )!;
    expect(bar.style.width).toBe("100%");
    expect((bar.firstElementChild as HTMLElement).style.width).toBe(
      `${(100 * 2) / 3}%`,
    );
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    expect(section.textContent).toContain("First draft: Reviewer");
    expect(section.textContent).toContain("Example model");
    expect(section.textContent).toContain("Suggest wording · accepted");
    expect(
      [...section.querySelectorAll("mark")].map((mark) => mark.textContent),
    ).toEqual(["clear clear."]);
    // The first row is Free Discussion.
    const rows = [...host.querySelectorAll("ul > li")].slice(1);
    await act(async () => rows[1].querySelector("button")!.click());
    expect(rows[1].textContent).toContain(
      "Suggest wording · accepted, later rewritten",
    );
    expect(rows[1].textContent).toContain(
      "Accepted wording no longer in the text · Free Discussion",
    );
    await act(async () => rows[2].querySelector("button")!.click());
    expect(rows[2].textContent).toContain("Suggest wording · pending");
    expect(rows[2].textContent).toContain("No decision recorded.");
    expect(
      [...rows[2].querySelectorAll("blockquote")].map(
        (quote) => quote.textContent,
      ),
    ).toEqual(["Reviewer keptWhy now?", "Assistant offeredWhy later?"]);

    const record = host.querySelector('[aria-label="Full record"]')!;
    const recordTrigger = record.querySelector("button")!;
    expect(recordTrigger.textContent).toBe("1 exchange");
    await act(async () => recordTrigger.click());
    expect(record.textContent).toContain("Summary · Chat 1");
    expect(record.textContent).toContain("Reviewer\nCheck my draft.");
    expect(record.textContent).toContain("Assistant\nClear.");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
