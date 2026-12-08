import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";
import { ReviewerTrace } from "./reviewer-trace";

it("renders stage chat counts, first-draft authors, and the saved exchange record", async () => {
  const trace: TraceDisclosure = {
    statement: "Example disclosure.",
    overview: ["1 of 5", "1"],
    models: ["Example model"],
    stages: [
      {
        label: "Summary",
        first: "Reviewer",
        chats: 1,
        consultations: 1,
        models: ["Example model"],
      },
      {
        label: "Questions",
        first: "Unknown",
        chats: 0,
        consultations: 0,
        models: [],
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
      root.render(<ReviewerTrace trace={trace} exportButton={null} />),
    );
    const facts = host.querySelector("dl")!;
    expect(
      [...facts.querySelectorAll("dd")].map((value) => value.textContent),
    ).toEqual(["1 of 5", "1", "Example model"]);
    expect(host.textContent).toContain(trace.free_discussion);
    const section = host.querySelector<HTMLLIElement>("ul > li")!;
    const trigger = section.querySelector("button")!;
    expect(trigger.textContent).toContain("1 chat · 1 exchange");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    expect(section.textContent).toContain("First draft: Reviewer");
    expect(section.textContent).toContain("Example model");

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
