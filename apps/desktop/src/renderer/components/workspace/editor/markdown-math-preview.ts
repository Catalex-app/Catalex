import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import katex from "katex";
import "katex/dist/katex.min.css";
import "./markdown-math-preview.css";

const mathFence = /^(\${2,})[^$]*$/;

// Let Markdown handle code, escapes and paragraph boundaries. Like remark-math,
// inline delimiters must be matching runs, while a flow fence can close longer.
export const sourceMarkdown = markdown({
  extensions: {
    defineNodes: [
      "InlineMath",
      "MathRow",
      { name: "DisplayMath", block: true },
    ],
    parseInline: [
      {
        name: "InlineMath",
        parse(context, next, from) {
          if (next !== 36 || context.char(from - 1) === 36) return -1;
          let start = from + 1;
          while (context.char(start) === 36) start++;
          for (let pos = start; pos < context.end; pos++) {
            if (context.char(pos) !== 36) continue;
            const close = pos;
            while (context.char(pos + 1) === 36) pos++;
            if (pos + 1 - close === start - from)
              return context.addElement(
                context.elt("InlineMath", from, pos + 1),
              );
          }
          return -1;
        },
      },
    ],
    parseBlock: [
      {
        name: "DisplayMath",
        before: "FencedCode",
        endLeaf(_, line) {
          return mathFence.test(line.text.slice(line.pos));
        },
        parse(context, line) {
          const opening = mathFence.exec(line.text.slice(line.pos));
          if (!opening || line.indent - line.baseIndent >= 4) return false;
          const from = context.lineStart + line.pos;
          const rows = [];
          // Follow Lezer's fenced code parser out of lists and quotes.
          const container = line as typeof line & { depth: number };
          while (context.nextLine() && container.depth >= context.depth) {
            const close = /^(\$+)[ \t]*$/.exec(line.text.slice(line.pos));
            if (
              close &&
              close[1].length >= opening[1].length &&
              line.indent - line.baseIndent < 4
            ) {
              const to = context.lineStart + line.pos + close[1].length;
              context.nextLine();
              context.addElement(context.elt("DisplayMath", from, to, rows));
              return true;
            }
            rows.push(
              context.elt(
                "MathRow",
                context.lineStart + line.basePos,
                context.lineStart + line.text.length,
              ),
            );
          }
          context.addElement(
            context.elt("DisplayMath", from, context.prevLineEnd()),
          );
          return true;
        },
      },
    ],
  },
});

export function formulaAtCaret(state: EditorState) {
  const { head, empty } = state.selection.main;
  if (!empty) return null;
  for (let node = syntaxTree(state).resolve(head); node; ) {
    if (node.name === "InlineMath") {
      const raw = state.sliceDoc(node.from, node.to);
      const width = raw.match(/^\$+/)![0].length;
      return {
        from: node.from,
        to: node.to,
        display: width > 1,
        source: raw.slice(width, -width),
      };
    }
    if (node.name === "DisplayMath") {
      const rows = node.getChildren("MathRow");
      if (!rows.length) return null;
      return {
        from: node.from,
        to: node.to,
        display: true,
        source: rows.map((row) => state.sliceDoc(row.from, row.to)).join("\n"),
      };
    }
    if (!node.parent) break;
    node = node.parent;
  }
  return null;
}

const popup = ViewPlugin.fromClass(
  class {
    private readonly box: HTMLElement;
    private readonly resize: ResizeObserver;
    private formula: ReturnType<typeof formulaAtCaret> = null;

    constructor(readonly view: EditorView) {
      this.box = view.dom.ownerDocument.createElement("div");
      this.box.className = "markdown-math-preview";
      this.box.dataset.testid = "markdown-math-preview";
      this.box.inert = true;
      this.box.setAttribute("aria-hidden", "true");
      this.resize = new ResizeObserver(this.position);
      this.resize.observe(this.box);
      view.scrollDOM.addEventListener("scroll", this.position);
      this.refresh();
    }

    update(update: ViewUpdate) {
      if (
        update.focusChanged ||
        update.selectionSet ||
        update.docChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.refresh();
      else if (update.geometryChanged || update.viewportChanged)
        this.position();
    }

    destroy() {
      this.resize.disconnect();
      this.view.scrollDOM.removeEventListener("scroll", this.position);
      this.box.remove();
    }

    private refresh() {
      const previous = this.formula;
      const formula = this.view.hasFocus
        ? formulaAtCaret(this.view.state)
        : null;
      this.formula = formula;
      if (!formula?.source.trim()) {
        this.box.remove();
        return;
      }
      if (
        previous?.source !== formula.source ||
        previous.display !== formula.display
      )
        katex.render(formula.source, this.box, {
          displayMode: formula.display,
          throwOnError: false,
        });
      if (!this.box.isConnected) {
        this.box.style.visibility = "hidden";
        this.view.dom.append(this.box);
      }
      this.position();
    }

    private readonly position = () => {
      if (!this.formula) return;
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          if (!this.formula) return null;
          const caret = view.coordsAtPos(view.state.selection.main.head);
          const bounds = view.scrollDOM.getBoundingClientRect();
          if (
            !caret ||
            caret.bottom <= bounds.top ||
            caret.top >= bounds.bottom ||
            caret.left < bounds.left ||
            caret.left > bounds.right
          )
            return null;
          const start = view.coordsAtPos(this.formula.from, 1) ?? caret;
          const end = view.coordsAtPos(this.formula.to, -1) ?? caret;
          const host = view.dom.getBoundingClientRect();
          const { width, height } = this.box.getBoundingClientRect();
          const below = Math.max(end.bottom, caret.bottom) + 6;
          const above = Math.min(start.top, caret.top) - 6 - height;
          // A long display may span both edges. Keep the active line clear.
          const top =
            below + height <= bounds.bottom - 8
              ? below
              : above >= bounds.top + 8
                ? above
                : caret.bottom + 6 + height <= bounds.bottom - 8
                  ? caret.bottom + 6
                  : caret.top - 6 - height;
          if (top < bounds.top + 8 || top + height > bounds.bottom - 8)
            return null;
          const left = Math.max(
            bounds.left + 8,
            Math.min(start.left, bounds.right - width - 8),
          );
          return { left: left - host.left, top: top - host.top };
        },
        write: (pos) => {
          this.box.style.visibility = pos ? "" : "hidden";
          if (!pos) return;
          this.box.style.left = `${pos.left}px`;
          this.box.style.top = `${pos.top}px`;
        },
      });
    };
  },
);

export const markdownMathPreview = [sourceMarkdown, popup];
