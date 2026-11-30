import { describe, expect, it } from "vitest";
import { parseReviewerReferences } from "./reviewer-references";

const first = '<ref file="paper.pdf" page="4">The condition is "x < y".</ref>';
const second = '<ref file="appendix.pdf" page="5">A supporting passage.</ref>';

describe("inline reviewer references", () => {
  it("numbers by appearance across blocks and reuses numbers for identical references", () => {
    const { text, references, uniqueReferences, marker } =
      parseReviewerReferences(
        [`A claim. ${first} Another. ${second}`, `Again. ${first}`],
        false,
      );
    expect(text).toEqual([
      `A claim. ${marker}0\uE001 Another. ${marker}1\uE001`,
      `Again. ${marker}2\uE001`,
    ]);
    expect(references.map(({ number }) => number)).toEqual([1, 2, 1]);
    expect(uniqueReferences).toEqual([references[0], references[1]]);
    expect(references[0]).toMatchObject({
      file: "paper.pdf",
      page: 4,
      quote: 'The condition is "x < y".',
    });
  });

  it("hides incomplete tags and passages while streaming", () => {
    for (const end of [
      "<",
      "<r",
      "<re",
      "<ref",
      '<ref file="paper.pdf"',
      '<ref file="paper.pdf" page="4">Partial < text</re',
    ]) {
      const { text, references } = parseReviewerReferences(
        [`Claim. ${end}`],
        true,
      );
      expect(text).toEqual(["Claim. "]);
      expect(references).toHaveLength(0);
    }
    expect(
      parseReviewerReferences([`Claim. ${first}`], true).references,
    ).toHaveLength(1);
  });

  it("uses Guided fingerprints and skips tags outside the saved references", () => {
    const result = parseReviewerReferences([`${second} ${first}`], false, [
      {
        id: "saved",
        file: "paper.pdf",
        page: 4,
        quote: 'The condition is "x < y".',
        documentRevision: "saved-pdf",
      },
    ]);
    expect(result.references).toEqual([
      {
        file: "paper.pdf",
        page: 4,
        quote: 'The condition is "x < y".',
        number: 1,
        documentRevision: "saved-pdf",
      },
    ]);
  });
});
