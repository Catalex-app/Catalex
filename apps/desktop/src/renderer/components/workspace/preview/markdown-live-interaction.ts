import {
  EditorSelection,
  type SelectionRange,
  type Text as EditorText,
} from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { markdownTextOffsets } from "./markdown-comment-source";
import {
  freezeMarkdownReveal,
  markdownLiveDecorations,
} from "./markdown-live-decorations";
import { markdownMathClickOffset } from "./markdown-live-math-position";
import {
  markdownLivePositionChanges,
  markdownLiveSourceRefresh,
} from "./markdown-live-sync";
import { markdownWidgetAtDOM } from "./markdown-live-widgets";

const widgetSelector = "[data-markdown-widget]";

type Point = { x: number; y: number };

function mathSourcePosition(
  view: EditorView,
  from: number,
  to: number,
  output: Element,
  { x, y }: Point,
  display?: {
    source: string;
    segments: NonNullable<ReturnType<typeof markdownWidgetAtDOM>>["segments"];
  },
) {
  const painted =
    output.querySelector(".katex-html, mjx-container svg") ?? output;
  const box = painted.getBoundingClientRect();
  const fraction = (position: number, start: number, length: number) =>
    length > 0 ? Math.max(0, Math.min(1, (position - start) / length)) : 0;
  // MathJax SVG has visual table rows but no TeX offsets. Use their
  // positions when the source has the same number of meaningful lines.
  const tables = painted.querySelectorAll('[data-mml-node="mtable"]');
  const rows =
    tables.length === 1
      ? Array.from(
          tables[0].querySelectorAll(
            '[data-mml-node="mtr"], [data-mml-node="mlabeledtr"]',
          ),
        )
      : [];
  let row = 0;
  let distance = Infinity;
  rows.forEach((element, index) => {
    const rect = element.getBoundingClientRect();
    const center = Math.abs(y - rect.top - rect.height / 2);
    if (center < distance) {
      row = index;
      distance = center;
    }
  });
  const offset = markdownMathClickOffset(
    display?.source ?? view.state.sliceDoc(from, to),
    fraction(x, box.left, box.width),
    fraction(y, box.top, box.height),
    rows.length > 1 ? { index: row, count: rows.length } : undefined,
    !!display,
  );
  if (!display) return from + offset;
  const segment = display.segments?.find(
    ({ fragmentFrom, fragmentTo }) =>
      fragmentFrom <= offset && offset <= fragmentTo,
  );
  return segment
    ? from + segment.sourceFrom + offset - segment.fragmentFrom
    : to;
}

function renderedTextOffset(root: HTMLElement, { x, y }: Point) {
  const doc = root.ownerDocument;
  const caret = doc.caretRangeFromPoint(x, y);
  if (caret && root.contains(caret.startContainer)) {
    const prefix = doc.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(caret.startContainer, caret.startOffset);
    return prefix.toString().length;
  }

  // A replacement widget is not editable, so the browser may put the DOM
  // caret outside it. Measure the nearest painted text in that case.
  const range = doc.createRange();
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const distance = (rect: DOMRect) =>
    Math.max(rect.top - y, y - rect.bottom, 0) ** 2 +
    Math.max(rect.left - x, x - rect.right, 0) ** 2;
  let closest: { node: Text; offset: number; distance: number } | undefined;
  let offset = 0;
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    const node = next as Text;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      const score = distance(rect);
      if (!closest || score < closest.distance)
        closest = { node, offset, distance: score };
    }
    offset += node.length;
  }
  if (!closest) return 0;

  const { node } = closest;
  let low = 0;
  let high = node.length;
  const caretRect = (position: number) => {
    range.setStart(node, position);
    range.collapse(true);
    return range.getBoundingClientRect();
  };
  while (low < high) {
    const middle = (low + high) >>> 1;
    const rect = caretRect(middle);
    if (y > rect.bottom || (y >= rect.top && x > rect.left)) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && distance(caretRect(low - 1)) < distance(caretRect(low))) low--;
  return closest.offset + low;
}

function widgetSourcePosition(
  view: EditorView,
  widget: NonNullable<ReturnType<typeof markdownWidgetAtDOM>>,
  hit: Element | null,
  element: HTMLElement,
  point: Point,
) {
  const { from, to, kind, segments, source } = widget;
  if (kind === "inline-math" || kind === "display-math")
    return mathSourcePosition(
      view,
      from,
      to,
      element,
      point,
      kind === "display-math" ? { source, segments } : undefined,
    );

  const sourceOffset = (offset: number) => {
    const segment =
      segments?.find(
        ({ fragmentFrom, fragmentTo }) =>
          fragmentFrom <= offset && offset < fragmentTo,
      ) ?? segments?.find(({ fragmentTo }) => offset === fragmentTo);
    return segment
      ? from + segment.sourceFrom + offset - segment.fragmentFrom
      : undefined;
  };
  if (kind === "table") {
    const math = hit?.closest<HTMLElement>("[data-markdown-math-from]");
    if (math) {
      const start = sourceOffset(Number(math.dataset.markdownMathFrom));
      const end = sourceOffset(Number(math.dataset.markdownMathTo));
      if (start !== undefined && end !== undefined)
        return mathSourcePosition(view, start, end, math, point);
    }
    const text = hit?.closest<HTMLElement>("[data-comment-start]");
    if (text) {
      const offsets = markdownTextOffsets(text, source);
      const offset = offsets?.[renderedTextOffset(text, point)];
      if (offset !== undefined) {
        const position = sourceOffset(offset);
        if (position !== undefined) return position;
      }
    }
  } else if (kind === "code") {
    const code = element.querySelector<HTMLElement>("pre > code");
    if (code && segments?.length) {
      const offset = Math.min(
        renderedTextOffset(code, point),
        segments[segments.length - 1].fragmentTo,
      );
      const position = sourceOffset(offset);
      if (position !== undefined) return position;
    }
  } else if (kind === "html") {
    const text = hit?.closest<HTMLElement>("[data-comment-start]");
    if (text && element.contains(text)) {
      const painted = element.ownerDocument.createRange();
      painted.selectNodeContents(text);
      const { x, y } = point;
      if (
        Array.from(painted.getClientRects()).some(
          ({ left, right, top, bottom }) =>
            left <= x && x <= right && top <= y && y <= bottom,
        )
      ) {
        const offsets = markdownTextOffsets(text, source);
        return from + (offsets?.[renderedTextOffset(text, point)] ?? 0);
      }
    }
    return from;
  } else if (kind === "inline-html") {
    return from;
  } else if (kind === "image") {
    const alt = source.indexOf("![");
    if (alt !== -1) return Math.min(from + alt + 2, to);
  }
  return Math.min(from + 1, to);
}

function paintedLineEdge(
  view: EditorView,
  line: Element,
  x: number,
  y: number,
) {
  const doc = line.ownerDocument;
  const walker = doc.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let first: Text | undefined;
  let last: Text | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (
      !text.length ||
      text.parentElement?.closest('[contenteditable="false"]')
    )
      continue;
    first ??= text;
    last = text;
  }
  if (!first || !last) return null;
  const range = doc.createRange();
  for (const [node, offset, assoc] of [
    [first, 0, 1],
    [last, last.length, -1],
  ] as const) {
    range.setStart(node, offset);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    // Browser mousedown coordinates are rounded, even for subpixel glyph edges.
    if (Math.abs(x - rect.x) <= 2 && rect.top <= y && y <= rect.bottom)
      return { pos: view.posAtDOM(node, offset), assoc };
  }
  return null;
}

function textPositionAt(
  view: EditorView,
  hit: Element | null,
  x: number,
  y: number,
) {
  const line = hit?.closest(".cm-line");
  if (!line || !view.contentDOM.contains(line))
    return view.posAndSideAtCoords({ x, y }, false);
  const caret = line.ownerDocument.caretRangeFromPoint(x, y);
  if (
    caret?.startContainer.nodeType === Node.TEXT_NODE &&
    line.contains(caret.startContainer)
  ) {
    return {
      pos: view.posAtDOM(caret.startContainer, caret.startOffset),
      assoc: caret.startOffset === 0 ? 1 : -1,
    };
  }
  // An element boundary can sit on the invisible marker at either edge.
  const edge = paintedLineEdge(view, line, x, y);
  if (edge) return edge;
  const estimated = view.posAndSideAtCoords({ x, y }, false);
  const from = view.posAtDOM(line, 0);
  const to = view.posAtDOM(line, line.childNodes.length);
  if (estimated.pos < from || estimated.pos > to)
    return x <= line.getBoundingClientRect().left
      ? { pos: from, assoc: 1 }
      : { pos: to, assoc: -1 };
  return estimated;
}

const lastClick = new WeakMap<
  EditorView,
  {
    doc: EditorText;
    x: number;
    y: number;
    hit: { pos: number; assoc: number };
  }
>();

export const markdownMouseSelection = EditorView.mouseSelectionStyle.of(
  (view, event) => {
    if (event.button !== 0) return null;
    const doc = view.dom.ownerDocument;
    const locate = (mouse: MouseEvent, initial = false) => {
      const { clientX: x, clientY: y } = mouse;
      const target = mouse.target as Element | null;
      const hit =
        initial && target?.nodeType === Node.ELEMENT_NODE
          ? target
          : doc.elementFromPoint(x, y);
      const widget = hit?.closest<HTMLElement>(widgetSelector);
      const span =
        widget &&
        view.contentDOM.contains(widget) &&
        markdownWidgetAtDOM(view, widget);
      return span
        ? {
            pos: widgetSourcePosition(view, span, hit, widget, { x, y }),
            assoc: 1,
          }
        : textPositionAt(view, hit, x, y);
    };
    const rangeAt = ({ pos, assoc }: { pos: number; assoc: number }) => {
      if (event.detail === 2) {
        return view.state.wordAt(pos) ?? EditorSelection.cursor(pos, assoc);
      }
      if (event.detail >= 3) {
        const line = view.state.doc.lineAt(pos);
        return EditorSelection.range(
          line.from,
          Math.min(line.to + 1, view.state.doc.length),
        );
      }
      return EditorSelection.cursor(pos, assoc);
    };
    const previous = lastClick.get(view);
    const x = event.clientX;
    const y = event.clientY;
    // The first mouseup may have revealed markers before the next press in
    // this click sequence. Keep selecting the original word or line.
    const hit =
      event.detail > 1 &&
      previous?.doc === view.state.doc &&
      Math.abs(previous.x - x) <= 3 &&
      Math.abs(previous.y - y) <= 3
        ? previous.hit
        : locate(event, true);
    lastClick.set(view, { doc: view.state.doc, x, y, hit });
    let start = rangeAt(hit);
    let selection = view.state.selection;
    let dragging = false;
    return {
      get(move, extend, multiple) {
        dragging ||=
          Math.abs(move.clientX - event.clientX) > 3 ||
          Math.abs(move.clientY - event.clientY) > 3;
        const target = dragging ? rangeAt(locate(move)) : start;
        if (extend)
          return selection.replaceRange(
            selection.main.extend(target.from, target.to),
          );
        let range: SelectionRange = target;
        if (dragging && target.from !== start.from) {
          range =
            target.from < start.from
              ? EditorSelection.range(start.to, target.from)
              : EditorSelection.range(start.from, target.to);
        }
        return multiple
          ? selection.addRange(range)
          : EditorSelection.create([range]);
      },
      update(update) {
        if (update.docChanged) {
          const changes =
            update.transactions[0]?.annotation(markdownLivePositionChanges) ??
            update.changes;
          start = start.map(changes);
          selection = selection.map(changes);
        }
      },
    };
  },
);

export function freezeMarkdownDuringPointer(view: EditorView) {
  const win = view.dom.ownerDocument.defaultView!;
  const outerWindow = win.parent;
  let pointer: number | null = null;
  let releaseFrame = 0;
  const begin = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerType === "touch") return;
    win.cancelAnimationFrame(releaseFrame);
    pointer = event.pointerId;
    view.dispatch({
      effects: freezeMarkdownReveal.of({ for: "pointer", frozen: true }),
    });
  };
  const end = (event: Event) => {
    if (event.type === "blur" && event.target !== win) return;
    if (
      pointer === null ||
      ("pointerId" in event && event.pointerId !== pointer)
    )
      return;
    pointer = null;
    // CodeMirror can finish its selection in the document's mouseup listener.
    // Keep that listener and the browser's click on the original layout.
    releaseFrame = win.requestAnimationFrame(() => {
      view.dispatch({
        effects: freezeMarkdownReveal.of({ for: "pointer", frozen: false }),
        userEvent: "select.pointer",
      });
    });
  };
  view.dom.addEventListener("pointerdown", begin, true);
  const events = ["pointerup", "pointercancel", "dragend"] as const;
  const targets = new Set([win, outerWindow]);
  const repairMissedRelease = (event: PointerEvent) => {
    if (event.buttons === 0) end(event);
  };
  win.addEventListener("blur", end);
  for (const target of targets) {
    for (const event of events) target.addEventListener(event, end, true);
    target.addEventListener("pointermove", repairMissedRelease, true);
  }
  return () => {
    win.cancelAnimationFrame(releaseFrame);
    win.removeEventListener("blur", end);
    view.dom.removeEventListener("pointerdown", begin, true);
    for (const target of targets) {
      for (const event of events) target.removeEventListener(event, end, true);
      target.removeEventListener("pointermove", repairMissedRelease, true);
    }
  };
}

// If an item gets shorter at the bottom of the pane, leave enough blank
// space below it to keep the current viewport in range through reveals and
// edits. The reserved space follows manual scrolling up.
export const markdownPreserveScrollRange = ViewPlugin.fromClass(
  class {
    private readonly root: HTMLElement;
    private readonly win: Window;
    private floor = 0;

    constructor(readonly view: EditorView) {
      const doc = view.dom.ownerDocument;
      this.root = doc.documentElement;
      this.win = doc.defaultView!;
      this.win.addEventListener("scroll", this.reduceFloor);
    }

    update(update: ViewUpdate) {
      if (
        update.transactions.some((transaction) =>
          transaction.annotation(markdownLiveSourceRefresh),
        )
      ) {
        this.setFloor(0);
        // A replacement can leave the old scroll offset in the permanent
        // blank room. Clamp to what the replacement can show on its own.
        const room = this.root.ownerDocument.getElementById(
          "markdown-scroll-room",
        );
        if (room && this.root.scrollTop) {
          update.view.requestMeasure({
            read: () =>
              Math.max(
                0,
                this.root.scrollTop +
                  room.getBoundingClientRect().top -
                  this.root.clientHeight,
              ),
            write: (limit) => {
              if (this.root.scrollTop > limit) this.root.scrollTop = limit;
            },
          });
        }
        return;
      }
      if (
        update.startState.field(markdownLiveDecorations).decorations !==
        update.state.field(markdownLiveDecorations).decorations
      )
        this.setFloor(this.root.scrollTop ? this.viewportEnd() : 0);
    }

    destroy() {
      this.win.removeEventListener("scroll", this.reduceFloor);
      this.setFloor(0);
    }

    private viewportEnd() {
      return Math.ceil(this.root.scrollTop + this.root.clientHeight);
    }

    private readonly reduceFloor = () => {
      if (this.floor)
        this.setFloor(
          this.root.scrollTop && Math.min(this.floor, this.viewportEnd()),
        );
    };

    private setFloor(floor: number) {
      if (this.floor === floor) return;
      this.floor = floor;
      if (floor)
        this.root.style.setProperty("--md-live-scroll-floor", `${floor}px`);
      else this.root.style.removeProperty("--md-live-scroll-floor");
    }
  },
);
