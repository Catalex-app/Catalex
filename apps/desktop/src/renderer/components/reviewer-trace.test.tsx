import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";
import { ReviewerTrace } from "./reviewer-trace";

it("renders the projected sentence marks and the estimated ownership strip", async () => {
  const trace: TraceDisclosure = {
    statement: "Example disclosure.",
    overview: ["1 of 5", "1", "1 of 1", "25%"],
    models: ["Example model"],
    requests: [["Suggest wording", 1]],
    stages: [
      {
        label: "Summary",
        first: "Reviewer",
        consultations: 1,
        wording: "1 of 1",
        share: 25,
        sentences: [
          [20, false],
          [20, true],
        ],
        requests: [["Suggest wording", 1]],
        accepted: [
          {
            before: "It matters.",
            after: [
              ["Calibration ", true],
              ["matters.", false],
            ],
          },
        ],
        declined: [],
      },
    ],
    earlier: null,
    scores: "No scores entered yet.",
    record: [],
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
      '[aria-label="25 of 100 squares from accepted suggestions"]',
    )!;
    expect(strip.children).toHaveLength(100);
    expect(strip.querySelectorAll('[data-credited="true"]')).toHaveLength(25);
    const section = host.querySelector<HTMLDetailsElement>(
      "[data-trace-section]",
    )!;
    expect(section.open).toBe(false);
    expect(
      [...section.querySelectorAll("[data-credited]")].map((bar) =>
        bar.getAttribute("data-credited"),
      ),
    ).toEqual(["false", "true"]);
    expect(section.querySelector("mark")?.textContent).toBe("Calibration ");
    expect(host.textContent).toContain("Example model");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
