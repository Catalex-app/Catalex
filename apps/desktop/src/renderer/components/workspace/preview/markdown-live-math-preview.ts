import { cellEditor, selectionCoords } from "./markdown-live-table-editor";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import {
  markdownLiveDecorations,
  markdownWidgetRenderer,
} from "./markdown-live-decorations";

function displaySourceCenter(view: EditorView, from: number, to: number) {
  const { node } = view.domAtPos(Math.min(from + 1, to));
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const line = element?.closest(".md-live-source-start");
  if (!line) return null;
  const { left, right } = line.getBoundingClientRect();
  if (!line.classList.contains("md-live-display-container"))
    return (left + right) / 2;

  // The tint of a nested formula starts after the quote bar or list indent.
  const win = line.ownerDocument.defaultView!;
  const css = win.getComputedStyle(line);
  const tint = win.getComputedStyle(line, "::before");
  return (
    (left +
      parseFloat(css.borderLeftWidth) +
      parseFloat(tint.left) +
      right -
      parseFloat(css.borderRightWidth) -
      parseFloat(tint.right)) /
    2
  );
}

export const markdownMathPreview = ViewPlugin.fromClass(
  class {
    private readonly dom: HTMLElement;
    private readonly win: Window;
    private readonly resize: ResizeObserver;
    private formula?: { from: number; to: number; block: boolean };
    private html = "";

    constructor(readonly view: EditorView) {
      const doc = view.dom.ownerDocument;
      this.win = doc.defaultView!;
      this.dom = doc.createElement("div");
      this.dom.className = "md-live-math-preview";
      this.dom.dataset.testid = "markdown-math-preview";
      this.dom.setAttribute("aria-hidden", "true");
      this.dom.inert = true;
      this.resize = new ResizeObserver(this.reposition);
      this.resize.observe(this.dom);
      this.win.addEventListener("scroll", this.reposition, true);
      this.win.addEventListener("resize", this.reposition);
      this.updatePreview();
    }

    update(update: ViewUpdate) {
      if (
        update.state.field(markdownLiveDecorations) !==
        update.startState.field(markdownLiveDecorations, false)
      )
        this.updatePreview();
      else if (update.geometryChanged) this.reposition();
    }

    destroy() {
      this.win.removeEventListener("scroll", this.reposition, true);
      this.win.removeEventListener("resize", this.reposition);
      this.resize.disconnect();
      this.dom.remove();
    }

    private updatePreview() {
      const state = this.view.state;
      const { plan, revealedFocus, revealedSelection } = state.field(
        markdownLiveDecorations,
      );
      const renderer = state.facet(markdownWidgetRenderer);
      const { head } = revealedSelection.main;
      const formula =
        (revealedFocus || cellEditor(this.view)?.hasFocus) && renderer
          ? plan.formulas.find(({ from, to }) => from <= head && head <= to)
          : undefined;
      this.formula = formula || undefined;
      if (!formula || !renderer) {
        this.dom.remove();
        return;
      }

      const html = renderer.render(
        formula.source ?? state.sliceDoc(formula.from, formula.to),
        formula.block ? "display-math" : "inline-math",
      );
      if (this.html !== html) {
        this.html = html;
        this.dom.innerHTML = html;
      }
      if (!this.dom.isConnected) {
        this.dom.style.visibility = "hidden";
        this.view.dom.append(this.dom);
      }
      this.reposition();
    }

    private readonly reposition = () => {
      if (!this.formula) return;
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          const formula = this.formula;
          if (!formula) return null;
          const start = selectionCoords(view, formula.from, 1);
          const end = selectionCoords(view, formula.to, -1);
          if (!start || !end) return null;
          const bounds = view.scrollDOM.getBoundingClientRect();
          const host = view.dom.getBoundingClientRect();
          const top = Math.min(start.top, end.top);
          const bottom = Math.max(start.bottom, end.bottom);
          if (bottom <= bounds.top || top >= bounds.bottom) return null;

          const size = this.dom.getBoundingClientRect();
          const gap = 6;
          const margin = 8;
          const below = bounds.bottom - bottom - gap - margin;
          const above = top - bounds.top - gap - margin;
          const flip = size.height > below && above > below;
          const y = flip ? top - gap - size.height : bottom + gap;
          const center = formula.block
            ? displaySourceCenter(view, formula.from, formula.to)
            : null;
          const x = center === null ? start.left : center - size.width / 2;
          return {
            x:
              Math.max(
                bounds.left + margin,
                Math.min(x, bounds.right - size.width - margin),
              ) - host.left,
            y:
              Math.max(
                bounds.top + margin,
                Math.min(y, bounds.bottom - size.height - margin),
              ) - host.top,
            side: flip ? "above" : "below",
          };
        },
        write: (position) => {
          this.dom.style.visibility = position ? "" : "hidden";
          if (!position) return;
          this.dom.style.left = `${position.x}px`;
          this.dom.style.top = `${position.y}px`;
          this.dom.dataset.side = position.side;
        },
      });
    };
  },
);
