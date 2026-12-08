export const REVIEWER_REFERENCE_EVENT = "catalex:reviewer-reference";

export interface ReviewerReference {
  file: string;
  page: number;
  quote: string;
}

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
  hideReferences = false,
) {
  const references: NumberedReference[] = [];
  const unique = new Map<string, NumberedReference>();
  let marker = "\uE000";
  while (blocks.some((block) => block.includes(marker))) marker += "\uE000";

  const text = blocks.map((block) => {
    const complete = block.replace(/<ref(?=\s|>)[\s\S]*?<\/ref>/gu, (tag) => {
      const match =
        /^<ref file="([^"]+)" page="([0-9]+)">([\s\S]*)<\/ref>$/u.exec(tag);
      if (hideReferences || !match) return "";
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
      let reference = unique.get(key);
      if (!reference) {
        reference = {
          file,
          page,
          quote,
          number: unique.size + 1,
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
