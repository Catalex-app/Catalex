import { Annotation, ChangeSet } from "@codemirror/state";
import { documentReplacementEdits } from "@/lib/document-model";

export const diskRefresh = Annotation.define<"exact" | "inferred">();

export function createDocumentChangeSet(
  before: string,
  after: string,
  lineSeparator?: string,
): ChangeSet {
  return ChangeSet.of(
    documentReplacementEdits(before, after),
    before.length,
    lineSeparator,
  );
}
