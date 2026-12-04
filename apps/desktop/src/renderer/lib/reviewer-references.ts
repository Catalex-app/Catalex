import type { ReviewSource } from "./reviewer-workflow";

export const REVIEWER_REFERENCE_EVENT = "catalex:reviewer-reference";

export type ReviewerReference = Pick<ReviewSource, "file" | "page" | "quote"> &
  Partial<Pick<ReviewSource, "documentRevision">>;

export type NumberedReference = ReviewerReference & { number: number };

export type ReviewerReferenceRequest = ReviewerReference & {
  reviewId?: string;
  onMarkChange?: (shown: boolean) => void;
};

function referenceKey({ file, page, quote }: ReviewerReference) {
  return JSON.stringify([file, page, quote]);
}

/** Replace literal references before Markdown can interpret their contents. */
export function parseReviewerReferences(
  blocks: readonly string[],
  streaming: boolean,
  sources?: readonly ReviewSource[],
) {
  const references: NumberedReference[] = [];
  const unique = new Map<string, NumberedReference>();
  const saved =
    sources && new Map(sources.map((source) => [referenceKey(source), source]));
  let marker = "\uE000";
  while (blocks.some((block) => block.includes(marker))) marker += "\uE000";

  const text = blocks.map((block) => {
    const complete = block.replace(/<ref(?=\s|>)[\s\S]*?<\/ref>/gu, (tag) => {
      const match =
        /^<ref file="([^"]+)" page="([0-9]+)">([\s\S]*)<\/ref>$/u.exec(tag);
      if (!match) return "";
      const [, file, rawPage, quote] = match;
      const page = Number(rawPage);
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        page > 0xffffffff ||
        !quote.trim()
      )
        return "";
      const key = referenceKey({ file, page, quote });
      const source = saved?.get(key);
      if (saved && !source) return "";
      let reference = unique.get(key);
      if (!reference) {
        reference = {
          file,
          page,
          quote,
          number: unique.size + 1,
          documentRevision: source?.documentRevision,
        };
        unique.set(key, reference);
      }
      references.push(reference);
      return `${marker}${references.length - 1}\uE001`;
    });
    return streaming
      ? complete.replace(/<ref(?=\s|>)[\s\S]*$|<(?:r(?:e(?:f)?)?)?$/u, "")
      : complete;
  });
  return { text, references, uniqueReferences: [...unique.values()], marker };
}

export type ParsedReviewerReferences = ReturnType<
  typeof parseReviewerReferences
>;
