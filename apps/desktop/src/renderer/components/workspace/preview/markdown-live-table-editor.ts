import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BetweenHorizontalStartIcon,
  BetweenHorizontalEndIcon,
  BetweenVerticalStartIcon,
  BetweenVerticalEndIcon,
  CodeXmlIcon,
  MinusIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import {
  CONTEXT_MENU_EVENT,
  editorClipboardActions,
  type ContextMenuRequest,
  type ContextAction,
} from "@/lib/context-menu";
import { isolateHistory, standardKeymap } from "@codemirror/commands";
import {
  selectCellComment,
  cellCommentDecorations,
} from "../editor/inline-comments";
import {
  StateEffect,
  StateField,
  RangeSet,
  EditorState,
  EditorSelection,
  type SelectionRange,
  Transaction,
} from "@codemirror/state";
import {
  EditorView,
  ViewPlugin,
  keymap,
  runScopeHandlers,
  type ViewUpdate,
  type DecorationSet,
  Decoration,
} from "@codemirror/view";
import {
  markdownLiveDecorations,
  showTableSource,
} from "./markdown-live-decorations";
import { tableSelectionRanges } from "./markdown-live-widgets";
import {
  blockClipboard,
  fillTable,
  parseTablePaste,
  type CellBlock,
  alignmentRules,
  columnRule,
  applyTableAction,
  canApplyTableAction,
  type TableAction,
  editTable,
  normalizeCell,
  tableAt,
  locateCell,
  type LiveTable,
} from "./markdown-live-table";

export function cellEditor(view: EditorView) {
  return view.plugin(tableEditor)?.inner;
}
export function selectionCoords(
  view: EditorView,
  pos: number,
  side: 1 | -1 = 1,
) {
  const active = view.plugin(tableEditor);
  if (
    active?.inner &&
    pos >= active.start &&
    pos <= active.start + active.inner.state.doc.length
  )
    return active.inner.coordsAtPos(pos - active.start, side);
  return active?.paintedCoords(pos) ?? view.coordsAtPos(pos, side);
}

function atVerticalEdge(
  inner: EditorView,
  key: string,
  { head, assoc }: SelectionRange,
) {
  const end = inner.state.doc.length;
  const rect = inner.coordsAtPos(head, assoc || 1);
  const edge = inner.coordsAtPos(key === "ArrowDown" ? end : 0);
  return !rect || !edge || Math.abs(rect.top - edge.top) <= 2;
}

type GridCell = HTMLTableCellElement;
function rowOf(cell: GridCell) {
  return (cell.parentElement as HTMLTableRowElement).rowIndex;
}

export function cellBlockRange(view: EditorView) {
  return view.plugin(tableEditor)?.block?.range;
}

// Map local marks while typing (including IME preedit), then reconcile
// against the outer document after its formatter has adjusted the offsets.
const replaceCellMarks = StateEffect.define<DecorationSet>();
const cellMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    const effect = tr.effects.find((e) => e.is(replaceCellMarks));
    return effect?.value ?? marks.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

class TableEditor {
  inner?: EditorView;
  start = 0;
  column?: number;
  private target?: HTMLTableCellElement;

  private composing = false;
  private localDoc?: EditorState["doc"];
  reveal = false;
  private sending = false;
  private frame = 0;
  private observer = new ResizeObserver(() => this.position());
  constructor(private view: EditorView) {
    view.dom.addEventListener("contextmenu", this.menu, true);
    view.dom.addEventListener("click", this.commentClick, true);
    view.dom.ownerDocument.addEventListener("mousedown", this.down, true);
    view.dom.ownerDocument.defaultView?.addEventListener(
      "blur",
      this.frameFocus,
    );
    view.dom.addEventListener("keydown", this.key, true);
    for (const type of ["copy", "cut", "paste"] as const)
      view.dom.addEventListener(type, this.clipboard, true);
  }
  block?: CellBlock & {
    anchor: GridCell;
    head: GridCell;
    table: LiveTable;
    range: { start: number; end: number };
  };
  private drag?: { cell: GridCell; nested: boolean; anchor?: number };
  private cellAt(target: EventTarget | null) {
    if (!(target instanceof Element)) return;
    if (this.inner?.dom.contains(target)) return this.target;
    const td = target.closest<GridCell>("td,th");
    if (
      td?.closest('[data-markdown-widget="table"]') &&
      this.view.contentDOM.contains(td)
    )
      return td;
  }
  // A press inside a preview iframe transfers focus without a mouse event
  // in the containing document.
  private frameFocus = () => {
    if (this.view.dom.ownerDocument.activeElement instanceof HTMLIFrameElement)
      this.dismiss();
  };
  private dismiss() {
    if ((!this.inner && !this.block) || this.composing) return;
    this.clearBlock();
    this.close(false);
    const { head, empty } = this.view.state.selection.main;
    if (!empty)
      this.view.dispatch({ selection: { anchor: head }, userEvent: "select" });
  }
  private down = (e: MouseEvent) => {
    if (e.button !== 0 || this.composing || e.metaKey || e.ctrlKey) return;
    const { view, inner } = this;
    if (!(e.target instanceof Element)) return;
    if (!view.contentDOM.contains(e.target) && !inner?.dom.contains(e.target)) {
      if (
        (!inner && !this.block) ||
        e.target.closest(
          '[data-selection-toolbar], [data-testid="markdown-live-toolbar"], [data-slot^="context-menu"], .cm-inlineCommentCard',
        )
      )
        return;
      this.dismiss();
      return;
    }
    const cell = this.cellAt(e.target);
    const anchor = this.block?.anchor ?? this.target;
    if (cell && e.shiftKey && anchor && this.selectBlock(anchor, cell)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    this.clearBlock();
    if (!cell) {
      // The outer view takes over immediately, even before pointer release.
      if (inner) this.close();
      return;
    }
    this.drag = { cell, nested: cell === this.target };
    const doc = cell.ownerDocument;
    doc.addEventListener("mousemove", this.move, true);
    doc.addEventListener("mouseup", this.endDrag, true);
  };
  private endDrag = () => {
    this.drag = undefined;
    const doc = this.view.dom.ownerDocument;
    doc.removeEventListener("mousemove", this.move, true);
    doc.removeEventListener("mouseup", this.endDrag, true);
  };
  private move = (e: MouseEvent) => {
    if (!e.buttons) return this.endDrag();
    const drag = this.drag;
    if (!drag) return;
    const { cell } = drag;
    const hit = cell.ownerDocument.elementFromPoint(e.clientX, e.clientY);
    const head = this.cellAt(hit);
    // The inner view only knows offsets within one cell. Preserve its original
    // anchor when a drag becomes a rectangle and then leaves the grid.
    drag.anchor ??= this.view.state.selection.main.anchor;
    if (head && (this.block || head !== cell) && this.selectBlock(cell, head)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (
      (hit && cell.closest("table")?.contains(hit)) ||
      (head === cell && this.inner)
    )
      return;
    this.clearBlock();
    // A press on the rendered grid already has an outer CodeMirror drag.
    if (!drag.nested) return;
    const pos = this.view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    e.preventDefault();
    e.stopPropagation();
    this.close();
    this.view.dispatch({
      selection: { anchor: drag.anchor, head: pos },
      userEvent: "select.pointer",
    });
  };
  private clearBlock() {
    if (!this.block) return;
    this.block = undefined;
    for (const cell of this.view.contentDOM.querySelectorAll(
      ".md-live-selected-cell",
    ))
      cell.classList.remove("md-live-selected-cell");
  }
  private selectBlock(anchor: GridCell, head: GridCell) {
    const grid = anchor.closest("table");
    const widget = grid?.closest<HTMLElement>('[data-markdown-widget="table"]');
    if (
      !grid ||
      !widget ||
      !grid.contains(head) ||
      !this.view.contentDOM.contains(widget)
    )
      return false;
    if (this.block?.head === head && this.block.anchor === anchor) return true;
    const table =
      this.block?.table ?? tableAt(this.view.state, this.view.posAtDOM(widget));
    if (!table) return false;
    const top = Math.min(rowOf(anchor), rowOf(head)),
      bottom = Math.max(rowOf(anchor), rowOf(head));
    const left = Math.min(anchor.cellIndex, head.cellIndex),
      right = Math.max(anchor.cellIndex, head.cellIndex);
    if (!table.rows[bottom] || right >= table.rows[0].cells.length)
      return false;
    this.close();
    this.clearBlock();
    const range = {
      start: table.rows[top].cells[left]?.from ?? table.rows[top].to,
      end: table.rows[bottom].cells[right]?.to ?? table.rows[bottom].to,
    };
    this.block = { anchor, head, table, top, bottom, left, right, range };
    for (let r = top; r <= bottom; r++)
      for (let c = left; c <= right; c++)
        grid.rows[r].cells[c].classList.add("md-live-selected-cell");
    const row = table.rows[rowOf(head)];
    this.view.focus();
    this.view.dispatch({
      selection: { anchor: row.cells[head.cellIndex]?.from ?? row.to },
      userEvent: "select.cells",
    });
    return true;
  }
  // A nonempty CodeMirror range loses the cursor's side of a soft wrap.
  // Keep it for consecutive vertical moves while this selection is current.
  private vertical?: { selection: EditorSelection; cursor: SelectionRange };
  private extendText(inner: EditorView, e: KeyboardEvent) {
    const { selection, doc } = inner.state;
    const { anchor, head } = selection.main;
    if (e.key === "ArrowLeft") return head > 0;
    if (e.key === "ArrowRight") return head < doc.length;
    const start =
      this.vertical?.selection === selection
        ? this.vertical.cursor
        : selection.main;
    if (atVerticalEdge(inner, e.key, start)) return false;
    const cursor = inner.moveVertically(start, e.key === "ArrowDown");
    inner.dispatch({
      selection: { anchor, head: cursor.head },
      userEvent: "select.keyboard",
      scrollIntoView: true,
    });
    this.vertical = { selection: inner.state.selection, cursor };
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  private key = (e: KeyboardEvent) => {
    if (e.isComposing || this.composing || e.metaKey || e.ctrlKey || e.altKey)
      return;
    const b = this.block;
    const head = b?.head ?? this.target;
    if (!head || !this.ownsInput(e)) return;
    if (e.shiftKey && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
      if (!b && this.inner && this.extendText(this.inner, e)) return;
      const grid = head.closest("table");
      const row =
        rowOf(head) +
        Number(e.key === "ArrowDown") -
        Number(e.key === "ArrowUp");
      const col =
        head.cellIndex +
        Number(e.key === "ArrowRight") -
        Number(e.key === "ArrowLeft");
      const next = grid?.rows[row]?.cells[col];
      if (next && this.selectBlock(b?.anchor ?? head, next))
        next.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (b && (e.key === "Delete" || e.key === "Backspace")) {
      this.clearContents(b);
    } else if (
      b &&
      (e.key === "Escape" || e.key === "Enter" || e.key.startsWith("Arrow"))
    ) {
      this.clearBlock();
      this.enter(b.table, rowOf(head), head.cellIndex);
    } else if (b && e.key.length === 1) {
      this.fill(b.table, b.top, b.left, [[e.key]], "input.type");
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  private ownsInput(e: Event) {
    return (
      e.target === this.view.contentDOM ||
      e.target === this.inner?.contentDOM ||
      (e.target instanceof Element &&
        (e.target.closest(".cm-content") === this.inner?.contentDOM ||
          e.target.closest(".cm-content") === this.view.contentDOM) &&
        !e.target.closest("textarea,input,button,.cm-inlineCommentCard"))
    );
  }
  private clipboard = (e: ClipboardEvent) => {
    const data = e.clipboardData;
    const b = this.block;
    if (
      !data ||
      this.composing ||
      !this.ownsInput(e) ||
      (!b && e.type !== "paste")
    )
      return;
    if (e.type === "paste") {
      if (!b && !this.inner) return;
      const plain = data.getData("text/plain");
      const rows = parseTablePaste(
        plain,
        (data.types.includes("text/markdown") &&
          data.getData("text/markdown").startsWith("| ")) ||
          /<table[\s>]/i.test(data.getData("text/html")),
      );
      if (!rows && !b) return;
      const table = b?.table ?? tableAt(this.view.state, this.start);
      const hit = table && locateCell(table, this.start, this.column);
      if (!table || (!hit && !b)) return;
      e.preventDefault();
      e.stopPropagation();
      if (rows || plain)
        this.fill(
          table,
          b?.top ?? hit!.row,
          b?.left ?? hit!.col,
          rows ?? [[plain]],
          "input.paste",
        );
    } else if (b) {
      const { tsv, markdown } = blockClipboard(this.view.state, b.table, b);
      data.setData("text/plain", tsv);
      data.setData("text/markdown", markdown);
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "cut") this.clearContents(b);
    }
  };
  private clearContents(b: NonNullable<TableEditor["block"]>) {
    this.fill(
      b.table,
      b.top,
      b.left,
      Array.from({ length: b.bottom - b.top + 1 }, () =>
        Array(b.right - b.left + 1).fill(""),
      ),
      "delete.cut",
    );
  }
  private fill(
    table: LiveTable,
    row: number,
    col: number,
    values: string[][],
    userEvent: string,
  ) {
    const { view } = this;
    if (view.state.readOnly || !view.state.facet(EditorView.editable)) return;
    const edit = fillTable(view.state, table, row, col, values);
    this.clearBlock();
    view.dispatch({
      changes: edit.changes,
      selection: { anchor: edit.start },
      annotations: isolateHistory.of("full"),
      userEvent,
    });
    view.plugin(tableEditor)?.sync();
  }
  // Focusing the nested editor dismisses an open selection toolbar. Activate
  // the annotation after focus has moved, using the outer document actions.
  private pendingComment?: string;
  private commentClick = (event: MouseEvent) => {
    const mark = (event.target as Element).closest<HTMLElement>(
      ".cm-inlineCommentMark",
    );
    const id = mark?.dataset.inlineCommentId;
    if (!mark || !id || !this.view.state.selection.main.empty || event.metaKey)
      return;
    if (this.inner?.dom.contains(mark)) selectCellComment(this.view.state, id);
    else if (mark.closest('[data-markdown-widget="table"]')) {
      this.pendingComment = id;
      this.schedule();
    }
  };
  private menu = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element) || event.defaultPrevented) return;
    const { view, inner } = this;
    const { state } = view;
    const cell = inner?.dom.contains(target)
      ? this.target
      : target.closest<HTMLTableCellElement>("th,td");
    const widget = cell?.closest<HTMLElement>('[data-markdown-widget="table"]');
    if (!cell || !widget || !view.contentDOM.contains(widget)) return;
    const from = view.posAtDOM(widget);
    const table = tableAt(state, from);
    const row = (cell.parentElement as HTMLTableRowElement).rowIndex;
    const col = cell.cellIndex;
    if (!table?.rows[row] || col < 0 || col >= table.rows[0].cells.length)
      return;
    event.preventDefault();
    const active = cell === this.target ? inner : undefined;
    const actions: ContextAction[] =
      active && !active.state.selection.main.empty
        ? editorClipboardActions(active)
        : [];
    const editable = () =>
      !view.state.readOnly &&
      view.state.facet(EditorView.editable) &&
      !this.composing;
    const current = () =>
      view.dom.isConnected &&
      view.state.doc === state.doc &&
      view.plugin(tableEditor) === this;
    const anchor = active
      ? this.start + active.state.selection.main.head
      : (table.rows[row].cells[col]?.from ?? table.rows[row].to);
    const rule = columnRule(state, table, col);
    const action = (
      operation: TableAction,
      icon: LucideIcon,
      label: string = operation,
      checked?: boolean,
    ): ContextAction => ({
      label,
      icon,
      checked,
      disabled: !editable() || !canApplyTableAction(table, row, col, operation),
      run: () => {
        if (!current() || !editable()) return;
        if (checked) return (active ?? view).focus();
        const edit = applyTableAction(view.state, table, row, col, operation);
        if (!edit) return;
        this.close();
        view.dispatch({
          changes: edit.changes,
          selection: { anchor: edit.start },
          annotations: isolateHistory.of("full"),
          userEvent: "input.table",
          scrollIntoView: operation === "Delete table",
        });
        view.focus();
        // A disjoint edit may have rebuilt the Live view plugins.
        const editor = view.plugin(tableEditor);
        if (editor && operation !== "Delete table") {
          editor.reveal = true;
          editor.sync();
        }
      },
    });
    const alignment = (
      operation: keyof typeof alignmentRules,
      icon: LucideIcon,
      label: string,
    ) => action(operation, icon, label, rule === alignmentRules[operation]);
    actions.push(
      {
        ...action("Insert row above", BetweenHorizontalStartIcon),
        separator: actions.length > 0,
      },
      action("Insert row below", BetweenHorizontalEndIcon),
      action("Delete row", Trash2Icon),
      {
        ...action("Insert column left", BetweenVerticalStartIcon),
        separator: true,
      },
      action("Insert column right", BetweenVerticalEndIcon),
      action("Delete column", Trash2Icon),
      {
        label: "Align column",
        icon: AlignCenterIcon,
        separator: true,
        disabled: !editable(),
        children: [
          alignment("Align column left", AlignLeftIcon, "Left"),
          alignment("Align column center", AlignCenterIcon, "Center"),
          alignment("Align column right", AlignRightIcon, "Right"),
          alignment("Align column default", MinusIcon, "Default"),
        ],
      },
      {
        icon: CodeXmlIcon,
        label: "Show table source",
        separator: true,
        disabled: this.composing,
        run: () => {
          if (!current() || this.composing) return;
          const top = cell.getBoundingClientRect().top;
          this.close();
          view.dispatch({
            effects: [
              showTableSource.of({ from, to: state.doc.lineAt(table.to).to }),
              EditorView.scrollIntoView(anchor, {
                y: "nearest",
                yMargin: 16,
              }),
            ],
            selection: { anchor },
          });
          view.focus();
          // The grid can shrink by hundreds of pixels. CodeMirror anchors
          // the following block during layout, so correct only a hidden caret.
          requestAnimationFrame(() => {
            if (!current() || view.state.selection.main.head !== anchor) return;
            const caret = view.coordsAtPos(anchor);
            const box = view.scrollDOM.getBoundingClientRect();
            if (caret && (caret.top < box.top || caret.bottom > box.bottom)) {
              const y = Math.max(
                box.top + 12,
                Math.min(top, box.bottom - 12 - (caret.bottom - caret.top)),
              );
              view.scrollDOM.scrollTop += caret.top - y;
            }
          });
        },
      },
      action("Delete table", Trash2Icon),
    );
    const focus = view.dom.ownerDocument.activeElement;
    window.dispatchEvent(
      new CustomEvent<ContextMenuRequest>(CONTEXT_MENU_EVENT, {
        detail: {
          actions,
          x: event.clientX,
          y: event.clientY,
          portalContainer:
            target.closest<HTMLElement>(
              '[role="dialog"], [role="alertdialog"]',
            ) ?? undefined,
          restoreFocus: () => {
            if (focus instanceof HTMLElement && focus.isConnected)
              focus.focus({ preventScroll: true });
          },
        },
      }),
    );
  };
  // CodeMirror's text layer skips replacement widgets. Repaint the mapped
  // runs after DOM reconciliation, even while source reveal is frozen.
  private painted: Range[] = [];
  // Before the cell editor opens, the outer view only knows the widget box.
  // Keep the endpoints of the painted text and measure them live on scroll.
  private firstRun?: Range;
  private lastRun?: Range;
  paintedCoords(pos: number) {
    const { from, to } = this.view.state.selection.main;
    if (pos === from && this.firstRun) return this.firstRun.getClientRects()[0];
    if ((pos === to || pos === to - 1) && this.lastRun) {
      const rects = this.lastRun.getClientRects();
      return rects[rects.length - 1];
    }
  }
  paintSelection() {
    const name = "catalex-table-selection";
    const { selection } = this.view.state;
    const { head, empty } = selection.main;
    // A range ending in a replacement widget would otherwise draw a caret
    // as tall as the entire grid. Leave the caret alone in source mode.
    let endsInGrid = false;
    if (!empty) {
      const { decorations } = this.view.state.field(markdownLiveDecorations);
      decorations.between(head, head, (_from, _to, value) => {
        if (value.spec.widget?.kind === "table") endsInGrid = true;
      });
    }
    this.view.dom.classList.toggle("md-live-table-range", endsInGrid);
    const highlight = CSS.highlights.get(name) ?? new Highlight();
    for (const range of this.painted) highlight.delete(range);
    this.painted = [];
    this.firstRun = this.lastRun = undefined;
    if (this.block || this.view.state.selection.ranges.every((r) => r.empty))
      return;
    for (const { range, selection: selected, widget } of tableSelectionRanges(
      this.view,
    )) {
      if (selected === selection.main) {
        if (selected.from >= widget.from) this.firstRun ??= range;
        if (selected.to <= widget.to) this.lastRun = range;
      }
      highlight.add(range);
      this.painted.push(range);
    }
    if (this.painted.length && !CSS.highlights.has(name))
      CSS.highlights.set(name, highlight);
  }
  update(update: ViewUpdate) {
    if (this.block) {
      if (
        !this.block.head.isConnected ||
        update.docChanged ||
        update.transactions.some(
          (t) => t.selection && !t.isUserEvent("select.cells"),
        )
      )
        this.clearBlock();
      else return;
    }
    if (this.sending) {
      this.schedule();
      return;
    }
    if (update.docChanged && this.inner) {
      if (
        this.composing &&
        update.changes.touchesRange(
          this.start,
          this.start + this.inner.state.doc.length,
        )
      ) {
        this.composing = false;
        this.close();
        return;
      }
      this.start = update.changes.mapPos(this.start, 1);
    }
    const pointer = update.transactions.some((t) =>
      t.isUserEvent("select.pointer"),
    );
    if (!this.inner && !pointer) return;
    if (update.state.field(markdownLiveDecorations).pointer) return;
    this.schedule();
  }
  schedule() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.view.plugin(tableEditor) !== this) return;
      this.sync();
      if (this.pendingComment)
        selectCellComment(this.view.state, this.pendingComment);
      this.pendingComment = undefined;
    });
  }
  sync() {
    if (this.block) return;
    const { view } = this;
    const { state } = view;
    const { from, to, anchor, head } = state.selection.main;
    const table = tableAt(state, head);
    const hit = table && locateCell(table, head, this.column);
    if (
      !hit ||
      from < hit.cell.start ||
      to > hit.cell.end ||
      state.readOnly ||
      !state.facet(EditorView.editable)
    )
      return this.close();
    const widget = Array.from(
      view.contentDOM.querySelectorAll<HTMLElement>(
        '[data-markdown-widget="table"]',
      ),
    ).find((el) => view.posAtDOM(el) === state.doc.lineAt(table.from).from);
    const target =
      widget?.querySelector("table")?.rows[hit.row]?.cells[hit.col];
    if (!target) return this.close();
    if (target !== this.target) {
      this.releaseTarget();
      this.target = target;
      target.classList.add("md-live-active-cell");
      this.observer.disconnect();
      target
        .closest("[data-markdown-widget]")
        ?.addEventListener("scroll", this.reposition);
      this.observer.observe(target);
      this.observer.observe(view.contentDOM);
    }
    // During typing, trailing spaces belong to the editor even when the
    // parser sees them as padding. External changes invalidate this spelling.
    if (
      this.localDoc === state.doc &&
      this.inner &&
      hit.cell.start <= this.start &&
      this.start <= hit.cell.end &&
      state.sliceDoc(this.start, this.start + this.inner.state.doc.length) ===
        this.inner.state.doc.toString()
    ) {
      hit.cell.from = this.start;
      hit.cell.text = this.inner.state.doc.toString();
    }
    const { cell } = hit;
    this.column = hit.col;
    this.start = cell.from;
    const local = (pos: number) =>
      Math.max(0, Math.min(cell.text.length, pos - cell.from));
    const selection = EditorSelection.single(local(anchor), local(head));
    const marks = cellCommentDecorations(
      state,
      this.start,
      this.start + cell.text.length,
    );
    if (!this.inner) {
      this.inner = new EditorView({
        parent: view.scrollDOM,
        state: EditorState.create({
          doc: cell.text,
          selection,
          extensions: [
            EditorView.editorAttributes.of({ class: "md-live-cell" }),
            EditorView.contentAttributes.of({ "aria-label": "Table cell" }),
            cellMarks.init(() => marks),
            EditorView.lineWrapping,
            EditorView.domEventHandlers({
              compositionstart: () => {
                this.composing = true;
              },
              compositionend: () => {
                queueMicrotask(() => {
                  if (this.composing) {
                    this.composing = false;
                    this.send("input.type.compose.start");
                  }
                });
              },
              keydown: (event) => {
                if (event.isComposing || this.composing) return false;
                if (
                  (event.metaKey || event.ctrlKey) &&
                  /^[zfysbi]$/i.test(event.key)
                ) {
                  const handled = runScopeHandlers(view, event, "editor");
                  if (handled) this.sync();
                  return handled;
                }
                if (!event.metaKey && !event.ctrlKey && !event.altKey)
                  return this.navigate(event);
                return false;
              },
            }),
            keymap.of(standardKeymap),
          ],
        }),
        dispatchTransactions: (transactions, editor) => {
          editor.update(transactions);
          if (
            !this.composing &&
            transactions.some((t) => t.docChanged || t.selection)
          )
            this.send(
              transactions
                .find((t) => t.docChanged)
                ?.annotation(Transaction.userEvent),
            );
        },
      });
    } else if (!this.composing) {
      const inner = this.inner;
      const changed = inner.state.doc.toString() !== cell.text;

      if (
        changed ||
        !selection.eq(inner.state.selection) ||
        !RangeSet.eq([marks], [inner.state.field(cellMarks)])
      )
        inner.update([
          inner.state.update({
            effects: replaceCellMarks.of(marks),
            changes: changed
              ? { from: 0, to: inner.state.doc.length, insert: cell.text }
              : undefined,
            selection,
          }),
        ]);
    }
    this.observer.observe(this.inner.contentDOM);
    this.position();
    if (view.hasFocus) this.inner.focus();
    if (this.reveal) {
      this.reveal = false;
      this.inner.dom.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  private releaseTarget() {
    if (!this.target) return;
    this.target.classList.remove("md-live-active-cell");
    this.target.style.removeProperty("height");
    this.target
      .closest("[data-markdown-widget]")
      ?.removeEventListener("scroll", this.reposition);
  }
  private reposition = () => this.position();
  private position() {
    if (!this.target || !this.inner) return;
    const scroller = this.view.scrollDOM;
    // A wrapped source cell can be taller than its rendered Markdown.
    const height = this.inner.contentDOM.getBoundingClientRect().height;
    if (height > 0) this.target.style.height = `${height + 13}px`;
    const box = scroller.getBoundingClientRect();
    const cell = this.target.getBoundingClientRect();
    Object.assign(this.inner.dom.style, {
      left: `${cell.left - box.left + scroller.scrollLeft}px`,
      top: `${cell.top - box.top + scroller.scrollTop}px`,
      width: `${cell.width}px`,
      minHeight: `${cell.height}px`,
      textAlign: getComputedStyle(this.target).textAlign,
    });
  }
  enter(table: LiveTable, row: number, col: number, offset = 0) {
    const next = table.rows[row]?.cells[col];
    this.column = col;
    const add = table.rows[row]
      ? null
      : editTable(this.view.state, table, row, col, "");
    const anchor = next
      ? next.from + Math.min(next.text.length, offset)
      : (add?.start ?? table.rows[row].to);
    this.reveal = true;
    this.view.dispatch({
      changes: add?.changes,
      selection: { anchor },
      userEvent: add ? "input" : "select.keyboard",
    });
    this.sync();
  }
  private navigate(event: KeyboardEvent) {
    const { view, inner } = this;
    const { key, shiftKey } = event;
    if (
      !inner ||
      !["Tab", "Enter", "ArrowUp", "ArrowDown", "Escape"].includes(key)
    )
      return false;
    const table = tableAt(view.state, this.start);
    const hit = table && locateCell(table, this.start, this.column);
    if (!hit) return false;
    let { row, col } = hit;
    const cols = table.rows[0].cells.length;
    let offset = 0;
    if (key === "Tab") {
      col += shiftKey ? -1 : 1;
      if (col < 0) {
        row--;
        col = cols - 1;
      }
      if (col >= cols) {
        row++;
        col = 0;
      }
    } else if (key === "Enter") row++;
    else if (key === "Escape") row = table.rows.length;
    else {
      const forward = key === "ArrowDown";
      const range = inner.state.selection.main;
      if (shiftKey || !range.empty || !atVerticalEdge(inner, key, range))
        return false;
      offset = range.head;
      row += forward ? 1 : -1;
    }
    if (
      row < 0 ||
      (row >= table.rows.length && key !== "Enter" && key !== "Tab")
    ) {
      const { doc } = view.state;
      const edge = row < 0 ? table.from : table.to;
      const line = doc.lineAt(edge).number + (row < 0 ? -1 : 1);
      const anchor =
        line < 1 || line > doc.lines
          ? edge
          : row < 0
            ? doc.line(line).to
            : doc.line(line).from;
      this.close();
      view.dispatch({
        selection: { anchor },
        scrollIntoView: true,
        userEvent: "select.keyboard",
      });
      view.focus();
    } else this.enter(table, row, col, offset);
    return true;
  }
  private send(userEvent?: string) {
    const inner = this.inner;
    if (!inner) return;
    const state = this.view.state;
    const table = tableAt(state, this.start);
    const hit = table && locateCell(table, this.start, this.column);
    if (!hit) return this.close();
    const text = inner.state.doc.toString();
    const range = inner.state.selection.main;
    const { insert, anchor, head } = normalizeCell(
      text,
      range.anchor,
      range.head,
    );
    if (insert !== text)
      inner.update([
        inner.state.update({
          changes: { from: 0, to: text.length, insert },
          selection: { anchor, head },
        }),
      ]);
    const edit =
      state.sliceDoc(this.start, this.start + insert.length) === insert &&
      insert.trim() === hit.cell.text
        ? null
        : editTable(state, table, hit.row, hit.col, insert);
    if (edit) this.start = edit.start;
    this.sending = true;
    try {
      this.view.dispatch({
        changes: edit?.changes,
        selection: { anchor: this.start + anchor, head: this.start + head },
        userEvent: edit ? userEvent : "select",
      });
      this.localDoc = this.view.state.doc;
    } finally {
      this.sending = false;
    }
  }
  close(restoreFocus = true) {
    cancelAnimationFrame(this.frame);
    const focused = this.inner?.hasFocus;
    this.observer.disconnect();
    this.releaseTarget();
    this.target = undefined;
    this.inner?.destroy();
    this.inner = undefined;
    this.column = undefined;
    this.localDoc = undefined;
    this.composing = false;
    if (focused && restoreFocus) this.view.focus();
  }
  destroy() {
    this.endDrag();
    this.view.dom.classList.remove("md-live-table-range");
    for (const range of this.painted)
      CSS.highlights.get("catalex-table-selection")?.delete(range);
    this.clearBlock();
    this.view.dom.ownerDocument.removeEventListener(
      "mousedown",
      this.down,
      true,
    );
    this.view.dom.ownerDocument.defaultView?.removeEventListener(
      "blur",
      this.frameFocus,
    );
    this.view.dom.removeEventListener("keydown", this.key, true);
    for (const type of ["copy", "cut", "paste"] as const)
      this.view.dom.removeEventListener(type, this.clipboard, true);
    this.view.dom.removeEventListener("contextmenu", this.menu, true);
    this.view.dom.removeEventListener("click", this.commentClick, true);
    this.close();
    cancelAnimationFrame(this.frame);
  }
}
export const tableEditor = ViewPlugin.fromClass(TableEditor, {
  provide: (plugin) =>
    EditorView.updateListener.of((update) => {
      if (
        update.selectionSet ||
        update.docChanged ||
        update.viewportChanged ||
        update.startState.field(markdownLiveDecorations, false)?.decorations !==
          update.state.field(markdownLiveDecorations).decorations
      )
        update.view.plugin(plugin)?.paintSelection();
    }),
});
