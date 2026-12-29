// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { findProjectCitationForZoteroItem } from "@/lib/zotero-scope";
import {
  buildProjectCitationIndex,
  getCitationContextAtCursor,
  getCitationKeyAtPosition,
  matchCitationEntries,
  parseBibtexEntries,
  parseLatexBibitems,
} from "./citation-index";

function cursor(marked: string) {
  return getCitationContextAtCursor(
    marked.replace("|", ""),
    marked.indexOf("|"),
  );
}

describe("project citations", () => {
  it("preserves trailing terms outside a protected field value", () => {
    const [entry] = parseBibtexEntries(
      '@misc{key, title={First} # suffix, journal="Vol." # number}',
      "a.bib",
    );
    expect(entry.title).toContain("suffix");
    expect(entry.venue).toContain("number");
  });

  it("parses protected punctuation, multiline values, macros and source locations", () => {
    const content = `% @book{ignored,}
@comment{@book{alsoIgnored,}}
@preamble{"x"}
@string{conf="Workshop, 2020"}
@InProceedings{Doe:20,
 title = "The {Big {Transformer}}, 100%
   Complete", % }
 author = {Doe, Jane AND John Roe},
 booktitle = CONF, date = {2020-02-01},
}
@book(other, year=1990, publisher={A, B})`;
    expect(parseBibtexEntries(content, "a.bib")).toEqual([
      {
        key: "Doe:20",
        entryType: "inproceedings",
        title: "The Big Transformer, 100% Complete",
        authors: ["Doe, Jane", "John Roe"],
        year: "2020",
        venue: "Workshop, 2020",
        sourcePath: "a.bib",
        offset: content.indexOf("@In"),
        line: 5,
        referenced: false,
      },
      expect.objectContaining({
        key: "other",
        year: "1990",
        venue: "A, B",
        line: 11,
      }),
    ]);
  });

  it("keeps manual entries and escaped percent signs at their original offsets", () => {
    const text = String.raw`% \bibitem{x}
\begin{thebibliography}{9}
\% \bibitem[Author]{a} First. % hidden
\bibitem{b} Second.
\end{thebibliography}`;
    expect(parseLatexBibitems(text, "a.tex")).toMatchObject([
      {
        key: "a",
        title: "First.",
        line: 3,
        offset: text.indexOf("\\bibitem["),
      },
      { key: "b", title: "Second.", line: 4 },
    ]);
  });

  it("prefers referenced sources over other files and then inline entries", () => {
    const index = buildProjectCitationIndex([
      {
        type: "tex",
        relativePath: "main.tex",
        content: String.raw`\bibliography{./dir/refs}
\addbibresource{more.bib}
\bibitem{Main} Shadow
\bibitem{Alt} Shadow
\bibitem{Inline} Manual`,
      },
      {
        type: "bib",
        relativePath: "a.bib",
        content: "@misc{Main,} @misc{Alt,}",
      },
      { type: "bib", relativePath: "dir/refs.bib", content: "@book{Main,}" },
      { type: "bib", relativePath: "more.bib", content: "@misc{More,}" },
    ]);
    expect(index.entries.map((e) => [e.key, e.referenced])).toEqual([
      ["Main", true],
      ["More", true],
      ["Alt", false],
      ["Inline", false],
    ]);
    expect(index.sources.get("dir/refs.bib")).toEqual(["main.tex"]);
    expect(index.byKey.get("Main")?.sourcePath).toBe("dir/refs.bib");
    expect(index.byKeyLower.get("alt")?.sourcePath).toBe("a.bib");
  });

  it("matches Zotero items by mapped key before falling back to the citekey, ignoring case", () => {
    const index = buildProjectCitationIndex([
      {
        type: "bib",
        relativePath: "refs.bib",
        content: "@book{Manual,} @book{Original,}",
      },
    ]);
    const ref = { libraryId: "user", key: "A" };
    const item = { ...ref, citekey: " ORIGINAL " };
    const mapped = { "user:A": "manual" };
    expect(findProjectCitationForZoteroItem(index, mapped, item)?.key).toBe(
      "Manual",
    );
    expect(
      findProjectCitationForZoteroItem(index, { "user:A": "stale" }, item)?.key,
    ).toBe("Original");
    expect(findProjectCitationForZoteroItem(index, mapped, ref)?.key).toBe(
      "Manual",
    );
    expect(findProjectCitationForZoteroItem(index, null, ref)).toBeUndefined();
    expect(
      findProjectCitationForZoteroItem(index, undefined, {
        ...ref,
        citekey: " ",
      }),
    ).toBeUndefined();
    expect(
      findProjectCitationForZoteroItem(null, mapped, item),
    ).toBeUndefined();
  });

  it("sorts by title, using keys for untitled entries and tied titles", () => {
    const entries = parseBibtexEntries(
      `@book{a, title={Zebra}}
       @book{z, title={Atlas}}
       @book{middle,}
       @book{b, title={Atlas}}
       @book{c, title={atlas}}`,
      "a.bib",
    );
    expect(
      matchCitationEntries(entries, "", new Set()).map((e) => e.key),
    ).toEqual(["b", "c", "z", "middle", "a"]);
  });

  it("ranks exact, prefix, substring, then metadata and requires every token", () => {
    const entries = parseBibtexEntries(
      `@misc{vas, title={Zebra}} @book{vase, title={Ocean}} @misc{canvas,}
    @article{abc, title={Vast sky}, author={Liu}, year=2019, journal="Science"}
    @misc{z, title={Vast sky}} @book{vast, title={Delta}}`,
      "a.bib",
    );
    entries[4].referenced = true;
    const keys = (q: string) =>
      matchCitationEntries(entries, q, new Set()).map((e) => e.key);
    expect(keys("VAS")).toEqual(["vas", "vast", "vase", "canvas", "z", "abc"]);
    expect(keys("science liu 2019 sky")).toEqual(["abc"]);
    expect(keys("liu 2020")).toEqual([]);
    expect(
      matchCitationEntries(entries, "", new Set(["abc"]), 2).map((e) => e.key),
    ).toEqual(["z", "canvas"]);
  });
});

describe("citation cursor and hover", () => {
  it.each([
    "cite",
    "citep[see][p. 4]",
    "autocite*",
    "Citet",
    "Textcite",
    "cites{x}",
    "parencites[see]{x}[p.1]",
  ])("handles %s", (command) => {
    expect(cursor(`\\${command}{|`)).toMatchObject({
      query: "",
      existingKeys: new Set(),
    });
  });

  it("replaces the entire current token, preserving spaces, separators and other keys", () => {
    expect(cursor("\\cite{a, va|s , c}")).toEqual({
      from: 9,
      to: 12,
      query: "va",
      existingKeys: new Set(["a", "c"]),
      braceFrom: 5,
      braceTo: 16,
    });
    expect(cursor("\\cite{a, |, c}")).toMatchObject({
      from: 9,
      to: 9,
      query: "",
      existingKeys: new Set(["a", "c"]),
    });
    expect(cursor("\\cite{a, b, vas|}")).toMatchObject({
      query: "vas",
      existingKeys: new Set(["a", "b"]),
    });
    expect(cursor("\\% \\cite{a,% comment\n b|}")).toMatchObject({
      query: "b",
      existingKeys: new Set(["a"]),
    });
  });

  it.each([
    "% \\cite{x|}",
    "\\\\% \\cite{|}",
    "\\cite{x% y|}",
    "\\cite{x}|",
    "\\cite{x}{y|}",
    "\\ref{x|}",
    "\\\\cite{|}",
  ])("ignores %s", (text) => {
    expect(cursor(text)).toBeNull();
  });

  it("protects prose after an unfinished citation", () => {
    expect(cursor("\\cite{vas| and more text\nNew paragraph")).toMatchObject({
      from: 6,
      to: 9,
      query: "vas",
    });
  });

  it("hits only the key under the mouse", () => {
    const text = "\\cite{a, bee} % \\cite{x}";
    expect(getCitationKeyAtPosition(text, 10)).toEqual({
      key: "bee",
      from: 9,
      to: 12,
    });
    expect(getCitationKeyAtPosition("\\cite{a}", 6)?.key).toBe("a");
    for (const pos of [0, 5, 7, 8, 12, 22])
      expect(getCitationKeyAtPosition(text, pos)).toBeNull();
  });
});
