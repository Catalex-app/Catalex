import { Facet, type Extension } from "@codemirror/state";
import { spellCheckExtension } from "@/lib/spelling/extension";

// Editable inline reviews still need to suppress prose diagnostics.
export const editorReviewMode = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

export function builtinEditorExtensions(path: string): Extension {
  return [spellCheckExtension(path)];
}
