import { isolateHistory, redo, undo } from "@codemirror/commands";
import {
  Annotation,
  type ChangeDesc,
  type ChangeSet,
  EditorState,
  type Extension,
  StateField,
  type Text,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

export interface MarkdownSourceEditor {
  view: EditorView;
  fileId: string;
  projectRoot: string | null;
  canEdit: () => boolean;
}

export function availableMarkdownSource(
  source: MarkdownSourceEditor | null,
  fileId: string | null,
  projectRoot: string | null,
) {
  return source?.fileId === fileId &&
    source.projectRoot === projectRoot &&
    source.canEdit()
    ? source
    : null;
}

const fromLivePane = Annotation.define<Transaction>();
export const markdownLiveSourceRefresh = Annotation.define<boolean>();
// Positions in the live pane still follow the original changes when the DOM
// needs a wider redraw.
export const markdownLivePositionChanges = Annotation.define<ChangeDesc>();
const liveViews = new WeakMap<EditorView, EditorView>();

const lastEditFromLivePane = StateField.define({
  create: () => false,
  update(last, transaction) {
    if (!transaction.docChanged) return last;
    return transaction.annotation(fromLivePane) !== undefined;
  },
});

function sameDocument(a: Text, b: Text) {
  return a.length === b.length && a.eq(b);
}

function redrawChanges(changes: ChangeSet, doc: Text) {
  let from = -1;
  let insertFrom = 0;
  let to = 0;
  let insertTo = 0;
  let count = 0;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (count++ === 0) {
      from = fromA;
      insertFrom = fromB;
    }
    to = toA;
    insertTo = toB;
  });
  // CodeMirror's incremental DOM update can reuse stale text and block widgets
  // between disjoint changes when replacement decorations also change. Redraw
  // the whole changed span, while mapping the selection with the original diff.
  return count > 1
    ? { from, to, insert: doc.slice(insertFrom, insertTo) }
    : changes;
}

function syncFromSource(
  live: EditorView,
  doc: Text,
  changes?: ChangeSet,
  refresh = true,
) {
  const state = live.state;
  if (sameDocument(state.doc, doc)) return;
  const redraw = changes && redrawChanges(changes, doc);
  const remap = redraw !== changes ? changes : undefined;
  const annotations = [
    Transaction.addToHistory.of(false),
    markdownLiveSourceRefresh.of(refresh),
  ];
  live.update([
    state.update({
      changes: redraw ?? { from: 0, to: state.doc.length, insert: doc },
      selection: remap && state.selection.map(remap),
      annotations: remap
        ? [...annotations, markdownLivePositionChanges.of(remap)]
        : annotations,
      filter: false,
    }),
  ]);
}

function applyLiveTransaction(live: EditorView, transaction: Transaction) {
  const changes = redrawChanges(transaction.changes, transaction.newDoc);
  if (
    changes === transaction.changes &&
    transaction.startState === live.state
  ) {
    live.update([transaction]);
    return;
  }
  live.update([
    live.state.update({
      changes,
      selection:
        changes === transaction.changes
          ? transaction.selection
          : transaction.newSelection,
      effects: transaction.effects,
      scrollIntoView: transaction.scrollIntoView,
      userEvent: transaction.annotation(Transaction.userEvent),
      annotations: markdownLivePositionChanges.of(transaction.changes),
      filter: false,
    }),
  ]);
}

export const markdownLiveSource = [
  lastEditFromLivePane,
  EditorState.transactionExtender.of((transaction) => {
    if (
      !transaction.docChanged ||
      transaction.annotation(Transaction.addToHistory) === false ||
      transaction.annotation(isolateHistory) !== undefined ||
      transaction.startState.field(lastEditFromLivePane) ===
        (transaction.annotation(fromLivePane) !== undefined)
    )
      return null;
    return { annotations: isolateHistory.of("before") };
  }),
  EditorView.updateListener.of((update) => {
    const live = liveViews.get(update.view);
    if (!live) return;

    const current = update.view.state;
    const fromThisUpdate = current === update.state;
    const accepted =
      fromThisUpdate && update.transactions.length === 1
        ? update.transactions[0].annotation(fromLivePane)
        : undefined;
    if (
      accepted &&
      sameDocument(live.state.doc, accepted.startState.doc) &&
      sameDocument(current.doc, accepted.newDoc)
    ) {
      applyLiveTransaction(live, accepted);
      return;
    }
    const changes =
      update.docChanged &&
      fromThisUpdate &&
      sameDocument(update.startState.doc, live.state.doc)
        ? update.changes
        : undefined;
    // Every mirrored update is excluded from live history. Consult the
    // source annotations to distinguish a refresh from edits and undo/redo.
    const refresh =
      !changes ||
      update.transactions.some(
        (transaction) =>
          transaction.docChanged &&
          transaction.annotation(Transaction.addToHistory) === false,
      );
    syncFromSource(live, current.doc, changes, refresh);
  }),
];

export function attachMarkdownLiveView(
  source: MarkdownSourceEditor,
  parent: HTMLElement,
  extensions: Extension,
) {
  const owner = source.view;
  const changeHistory = (command: typeof undo) => {
    if (source.canEdit()) command(owner);
    return true;
  };
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: owner.state.doc,
      extensions: [
        keymap.of([
          { key: "Mod-z", run: () => changeHistory(undo) },
          { key: "Mod-Shift-z", run: () => changeHistory(redo) },
        ]),
        EditorView.domEventHandlers({
          beforeinput(event) {
            if (event.inputType === "historyUndo") return changeHistory(undo);
            if (event.inputType === "historyRedo") return changeHistory(redo);
            return false;
          },
        }),
        extensions,
      ],
    }),
    dispatchTransactions(transactions, live) {
      let expectedState = live.state;
      for (const transaction of transactions) {
        if (
          !sameDocument(live.state.doc, owner.state.doc) ||
          !sameDocument(transaction.startState.doc, owner.state.doc)
        ) {
          // An edit calculated against stale positions cannot be replayed.
          syncFromSource(live, owner.state.doc);
          return;
        }
        if (transaction.startState !== expectedState) return;
        expectedState = transaction.state;
        if (!transaction.docChanged) {
          applyLiveTransaction(live, transaction);
          continue;
        }
        if (!source.canEdit()) return;
        owner.dispatch({
          changes: transaction.changes,
          annotations: [
            fromLivePane.of(transaction),
            Transaction.addToHistory.of(
              transaction.annotation(Transaction.addToHistory) !== false,
            ),
            Transaction.userEvent.of(
              transaction.annotation(Transaction.userEvent) ?? "input",
            ),
          ],
        });
        // A source filter or custom dispatch may replace or reject the edit.
        syncFromSource(live, owner.state.doc);
        if (!sameDocument(live.state.doc, transaction.newDoc)) return;
      }
    },
  });
  liveViews.set(owner, view);
  return {
    view,
    destroy() {
      if (liveViews.get(owner) === view) liveViews.delete(owner);
      view.destroy();
    },
  };
}
