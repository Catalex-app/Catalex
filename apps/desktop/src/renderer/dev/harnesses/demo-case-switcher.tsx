// Demo only: a floating picker for the Reviewer workspace demo cases. It is
// rendered by the debug window when the link carries `&cases`, and never by the
// app itself.

const CASES: Array<[label: string, query: string]> = [
  ["Filled review, no proposal", "demo=all"],
  ["New review (empty stages)", ""],
  ["Proposal: Summary", "demo=all&draft=summary"],
  ["Proposal: several chunks", "demo=all&draft=summary&chunks"],
  ["Proposal: conflict (three-way)", "demo=all&draft=summary&conflict"],
  ["Proposal: apply fails once", "demo=all&draft=summary&applyError"],
  ["Stage save: file changed on disk", "demo=all&stageExternalChange"],
  ["Stage Preview (click Preview)", "demo=all&stagePreview"],
  ["Stage Preview hidden during review", "demo=all&draft=summary&stagePreview"],
  ["Git: merge with a stage draft", "demo=all&git=conflict&draft=summary"],
  [
    "Draft: off-stage changes skipped",
    "demo=all&draft=summary&outsideStages=notes.md,appendix.md,data.csv,results.txt",
  ],
  ["Chat: review draft link", "demo=all&draft=questions,summary&draftChat"],
  [
    "Proposal: three stages, one draft",
    "demo=all&draft=questions,summary,weakPoints",
  ],
  ["Proposal from Free Discussion", "demo=all&draft=freeDiscussion"],
  ["Waiting link (from Free Discussion)", "demo=all&draft=summary&waiting"],
  ["Many PDFs", "demo=all&many"],
  ["Git: ready (Artisan)", "demo=all&git=ready"],
  ["Git: merge conflict", "demo=all&git=conflict"],
  ["Git: rebase conflict", "demo=all&git=conflict&rebase"],
  ["Git: text conflict", "demo=all&git=text-conflict"],
];

const href = (query: string) =>
  `?debug=reviewer-workspace${query ? `&${query}` : ""}&cases`;

export function DemoCaseSwitcher() {
  const current = window.location.search
    .replace(/^\?debug=reviewer-workspace&?/, "")
    .replace(/&?cases$/, "");
  const index = CASES.findIndex(([, query]) => query === current);
  const go = (next: number) => {
    const [, query] = CASES[(next + CASES.length) % CASES.length];
    window.location.search = href(query);
  };
  const button = {
    border: "1px solid #8884",
    borderRadius: 6,
    padding: "2px 8px",
    background: "transparent",
    color: "inherit",
    cursor: "pointer",
  } as const;
  return (
    <div
      data-demo-case-switcher
      style={{
        position: "fixed",
        left: "50%",
        bottom: 6,
        transform: "translateX(-50%)",
        zIndex: 2147483647,
        display: "flex",
        gap: 6,
        alignItems: "center",
        padding: "4px 8px",
        borderRadius: 10,
        background: "#1f2937",
        color: "#f9fafb",
        font: "12px system-ui, sans-serif",
        boxShadow: "0 2px 10px #0006",
      }}
    >
      <span style={{ opacity: 0.7 }}>Demo</span>
      <button
        type="button"
        style={button}
        onClick={() => go(index - 1)}
        aria-label="Previous demo case"
      >
        ‹
      </button>
      <select
        aria-label="Demo case"
        value={index}
        onChange={(event) => go(Number(event.target.value))}
        style={{ ...button, background: "#1f2937", maxWidth: 260 }}
      >
        {index < 0 && <option value={-1}>Custom link</option>}
        {CASES.map(([label], i) => (
          <option key={label} value={i}>
            {i + 1}. {label}
          </option>
        ))}
      </select>
      <button
        type="button"
        style={button}
        onClick={() => go(index + 1)}
        aria-label="Next demo case"
      >
        ›
      </button>
    </div>
  );
}
