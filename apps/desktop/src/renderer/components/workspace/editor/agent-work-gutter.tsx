import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Hint } from "@/components/ui/tooltip";
import {
  type AgentWorkTabRange,
  type MergedAgentWorkBlock,
  formatAgentWorkTooltip,
  mergeAgentWorkBlocks,
} from "@/lib/agent-work-focus";
import { selectionReplaced } from "@/lib/chat-context";
import { diskRefresh } from "./document-changes";
import "./agent-work-gutter.css";

export const AGENT_WORK_UPDATE_EVENT = "catalex:agent-work-update";

export const setAgentWorkRangesEffect =
  StateEffect.define<AgentWorkTabRange[]>();

export const agentWorkRangesField = StateField.define<AgentWorkTabRange[]>({
  create: () => [],
  update(value, tr) {
    let next = value;
    if (tr.docChanged && next.length > 0) {
      let changed = false;
      const mapped = next.map((entry) => {
        if (entry.start >= entry.end) return entry;
        const start = tr.changes.mapPos(entry.start, 1);
        const end = tr.changes.mapPos(entry.end, -1);
        if (
          start >= end ||
          selectionReplaced(
            tr.changes,
            entry.start,
            entry.end,
            tr.annotation(diskRefresh) === "inferred",
          )
        ) {
          changed = true;
          return { ...entry, start: 0, end: 0 };
        }
        if (start !== entry.start || end !== entry.end) {
          changed = true;
          return { ...entry, start, end };
        }
        return entry;
      });
      if (changed) next = mapped;
    }

    for (const effect of tr.effects) {
      if (!effect.is(setAgentWorkRangesEffect)) continue;
      const incoming = effect.value;
      if (next.length === 0 && incoming.length === 0) continue;
      const existingById = new Map(next.map((entry) => [entry.id, entry]));
      next = incoming.map((entry) => {
        const current = existingById.get(entry.id);
        if (current && current.filePath === entry.filePath) {
          return {
            ...entry,
            start: current.start,
            end: current.end,
          };
        }
        return entry;
      });
    }
    return next;
  },
});

export const agentWorkUpdateListener = EditorView.updateListener.of(
  (update) => {
    if (
      update.docChanged ||
      update.geometryChanged ||
      update.startState.field(agentWorkRangesField, false) !==
        update.state.field(agentWorkRangesField, false)
    ) {
      update.view.dom.dispatchEvent(new Event(AGENT_WORK_UPDATE_EVENT));
    }
  },
);

export function getAgentWorkBlocks(state: EditorState): MergedAgentWorkBlock[] {
  const ranges = state.field(agentWorkRangesField, false);
  if (!ranges?.length) return [];
  return mergeAgentWorkBlocks(state.doc, ranges);
}

export function agentWorkOwnsLine(
  state: EditorState,
  lineNumber: number,
): boolean {
  return getAgentWorkBlocks(state).some(
    (block) => lineNumber >= block.startLine && lineNumber <= block.endLine,
  );
}

export function collectMappedAgentWorkRanges(
  state: EditorState,
): Map<string, { start: number; end: number } | null> {
  const mapped = new Map<string, { start: number; end: number } | null>();
  for (const entry of state.field(agentWorkRangesField, false) ?? []) {
    mapped.set(
      entry.id,
      entry.start < entry.end ? { start: entry.start, end: entry.end } : null,
    );
  }
  return mapped;
}

interface MeasuredWorkBar {
  key: string;
  startLine: number;
  endLine: number;
  top: number;
  height: number;
  left: number;
  width: number;
  tooltip: string;
}

function barsEqual(
  a: readonly MeasuredWorkBar[],
  b: readonly MeasuredWorkBar[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => {
    const other = b[index];
    return (
      item.key === other?.key &&
      item.startLine === other.startLine &&
      item.endLine === other.endLine &&
      Math.abs(item.top - other.top) < 0.5 &&
      Math.abs(item.height - other.height) < 0.5 &&
      Math.abs(item.left - other.left) < 0.5 &&
      Math.abs(item.width - other.width) < 0.5 &&
      item.tooltip === other.tooltip
    );
  });
}

const HIT_PADDING_PX = 3;

/**
 * Renders one seamless neutral traveling beam per merged active-work block
 * directly inside CodeMirror's 4px left change-bar lane, with a quiet delayed
 * 1-line tooltip on hover.
 */
export function AgentWorkGutterOverlay({ view }: { view: EditorView }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [bars, setBars] = useState<MeasuredWorkBar[]>([]);

  useEffect(() => {
    let disposed = false;
    let frame = 0;

    const measure = () => {
      if (disposed || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (disposed || !view.dom.isConnected) return;
        view.requestMeasure({
          key: "agent-work-gutter-overlay",
          read: (editorView) => {
            const blocks = getAgentWorkBlocks(editorView.state);
            const gutters =
              editorView.dom.querySelector<HTMLElement>(".cm-gutters");
            const targetHost = gutters ?? editorView.scrollDOM;
            if (!blocks.length) return { targetHost, next: [] };

            const hostRect = targetHost.getBoundingClientRect();
            const isScrollDom = targetHost === editorView.scrollDOM;
            const scrollTopOffset = isScrollDom
              ? editorView.scrollDOM.scrollTop
              : 0;
            const scrollLeftOffset = isScrollDom
              ? editorView.scrollDOM.scrollLeft
              : 0;
            const gutterStyles = gutters ? getComputedStyle(gutters) : null;
            const parsedInset = Number.parseFloat(
              gutterStyles?.getPropertyValue("--editor-change-bar-inset") ?? "",
            );
            const parsedWidth = Number.parseFloat(
              gutterStyles?.getPropertyValue("--editor-change-bar-width") ?? "",
            );
            const fallbackInset =
              Number.isFinite(parsedInset) && parsedInset >= 0
                ? parsedInset
                : 4;
            const fallbackWidth =
              Number.isFinite(parsedWidth) && parsedWidth > 0 ? parsedWidth : 4;
            const gutterEl = editorView.dom.querySelector<HTMLElement>(
              ".cm-gitChangeGutter, .cm-changeGutter",
            );
            const gutterRect = gutterEl?.getBoundingClientRect();
            const left = gutterRect
              ? gutterRect.left - hostRect.left + scrollLeftOffset
              : fallbackInset;
            const width =
              gutterRect && gutterRect.width > 0
                ? gutterRect.width
                : fallbackWidth;

            const next: MeasuredWorkBar[] = blocks.map((block) => {
              const docLen = editorView.state.doc.length;
              const firstBlock = editorView.lineBlockAt(
                Math.min(block.from, docLen),
              );
              const lastBlock = editorView.lineBlockAt(
                Math.min(Math.max(block.from, block.to - 1), docLen),
              );
              return {
                key: `${block.startLine}:${block.endLine}`,
                startLine: block.startLine,
                endLine: block.endLine,
                top:
                  firstBlock.top +
                  editorView.documentTop -
                  hostRect.top +
                  scrollTopOffset +
                  1,
                height: Math.max(12, lastBlock.bottom - firstBlock.top - 2),
                left,
                width,
                tooltip: formatAgentWorkTooltip(block.tabs),
              };
            });
            return { targetHost, next };
          },
          write: ({ targetHost, next }) => {
            if (disposed) return;
            setHost((current) =>
              current === targetHost ? current : targetHost,
            );
            setBars((current) => (barsEqual(current, next) ? current : next));
          },
        });
      });
    };

    const resize = new ResizeObserver(measure);
    resize.observe(view.scrollDOM);
    const gutters = view.dom.querySelector<HTMLElement>(".cm-gutters");
    if (gutters) resize.observe(gutters);
    view.dom.addEventListener(AGENT_WORK_UPDATE_EVENT, measure);
    measure();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      view.dom.removeEventListener(AGENT_WORK_UPDATE_EVENT, measure);
    };
  }, [view]);

  if (!host || !bars.length) return null;

  return createPortal(
    bars.map((bar) => (
      <Hint key={bar.key} content={bar.tooltip} side="top">
        <div
          role="img"
          className="cm-agentWorkHit"
          data-agent-work-bar=""
          data-agent-work-lines={`${bar.startLine}-${bar.endLine}`}
          aria-label={bar.tooltip}
          style={{
            top: bar.top,
            height: bar.height,
            left: Math.max(0, bar.left - HIT_PADDING_PX),
            width: bar.width + HIT_PADDING_PX * 2,
          }}
        >
          <span className="cm-agentWorkBar" />
        </div>
      </Hint>
    )),
    host,
  );
}
