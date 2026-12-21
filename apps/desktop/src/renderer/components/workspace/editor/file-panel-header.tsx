import { DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { useEditorStatisticsOverflow } from "./use-editor-statistics-overflow";
import { hideShortcutKeysClassName } from "@/components/ui/kbd";
import { Hint } from "@/components/ui/tooltip";
import { getFileType, type ProjectFileType } from "@/lib/project-files";
import { cn } from "@/lib/utils";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  WorkspacePanelHeader,
  useWorkspacePanelAnimating,
} from "../workspace-panel";
import {
  toolbarProbesClassName,
  useToolbarOverflow,
} from "../use-toolbar-overflow";
import { getFileIcon } from "../sidebar-files";

type OverflowControl = { id: string; probeClassName: string; menu: ReactNode };
const actionClassName = "flex shrink-0 items-center gap-1 whitespace-nowrap";

const textFileLabels: Record<string, string> = {
  tex: "LaTeX",
  ltx: "LaTeX",
  latex: "LaTeX",
  bib: "BibTeX",
  bst: "BibTeX style",
  sty: "LaTeX package",
  cls: "LaTeX class",
  clo: "LaTeX class options",
  def: "TeX definitions",
  cfg: "Configuration",
  fd: "LaTeX font definitions",
  dtx: "Documented LaTeX source",
  ins: "LaTeX installer",
  bbx: "BibLaTeX bibliography style",
  cbx: "BibLaTeX citation style",
  lbx: "BibLaTeX localization",
  ist: "MakeIndex style",
  xdy: "Xindy style",
  md: "Markdown",
  markdown: "Markdown",
  txt: "Plain text",
  json: "JSON",
  jsonc: "JSON with comments",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  xml: "XML",
  csv: "CSV",
  tsv: "TSV",
};

function textFileLabel(fileName?: string) {
  const name = fileName?.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (name === "latexmkrc" || name === ".latexmkrc")
    return "Latexmk configuration";
  const extension = name.includes(".") ? name.split(".").pop()! : "";
  return Object.prototype.hasOwnProperty.call(textFileLabels, extension)
    ? textFileLabels[extension]
    : "Text editor";
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  const unit = bytes < 1024 * 1024 ? 1024 : 1024 * 1024;
  return `${Number((bytes / unit).toFixed(1))} ${unit === 1024 ? "KB" : "MB"}`;
}

export function FilePanelHeader({
  fileName,
  fileSize,
  fileType,
  deleted = false,
  children,
  label = "File information",
  textEditor = false,
  toolbarContent,
  controls = [],
  renderControls,
  textStatistics,
  findAction,
  findOpen,
}: {
  fileName?: string;
  fileSize?: number;
  fileType?: ProjectFileType;
  deleted?: boolean;
  children?: ReactNode;
  label?: string;
  textEditor?: boolean;
  toolbarContent?: ReactNode;
  controls?: OverflowControl[];
  renderControls?: (hidden: number) => ReactNode;
  findAction?: () => void;
  findOpen?: boolean;
  textStatistics?: {
    wordCount: number;
    characterCount: number;
    selectedWords: number;
    selectedCharacters: number;
  };
}) {
  const {
    headerRef,
    statisticsRef,
    otherControlsRef,
    overflow,
    findInOverflow,
    otherControlsVisible,
    setActionsOpen,
  } = useEditorStatisticsOverflow(!!findAction && !findOpen);
  const fileHeaderRef = useRef<HTMLElement>(null);
  const [{ level }, setLayout] = useState({ level: 0, extraInOverflow: false });
  const [fileActionsOpen, setFileActionsOpen] = useState(false);
  const animating = useWorkspacePanelAnimating();
  const controlCount = controls.length;
  const lastLevel = 2 + controlCount;
  const readWidths = useCallback(
    (probeWidth: (index: number) => number) => {
      const header = fileHeaderRef.current;
      if (!header || fileActionsOpen) return;
      const style = getComputedStyle(header);
      // Reserve the 56px gesture area, 24px actions button, and 9px separator.
      const available =
        header.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight) -
        56 -
        33;
      return {
        available,
        required: (level: number) => {
          let trailingWidth = probeWidth(level === 0 ? 0 : 1);
          const hidden = Math.max(0, level - 2);
          for (let index = hidden; index < controlCount; index++) {
            trailingWidth += (trailingWidth ? 4 : 0) + probeWidth(index + 3);
          }
          return trailingWidth + (level < 2 ? probeWidth(2) : 0);
        },
      };
    },
    [fileActionsOpen, controlCount],
  );
  const resizeTargets = useCallback(
    (probes: HTMLDivElement | null) => [
      fileHeaderRef.current,
      ...Array.from(probes?.children ?? []),
    ],
    [],
  );
  const { probesRef, scheduleMeasure } = useToolbarOverflow({
    setLayout,
    lastLevel,
    readWidths,
    resizeTargets,
    animating,
  });
  useLayoutEffect(scheduleMeasure, [scheduleMeasure, textEditor]);
  if (textEditor) {
    const typeLabel = textFileLabel(fileName);
    const selected = (textStatistics?.selectedCharacters ?? 0) > 0;
    const words = textStatistics
      ? `${selected ? `${textStatistics.selectedWords.toLocaleString()}/` : ""}${textStatistics.wordCount.toLocaleString()}`
      : "";
    const characters = textStatistics
      ? `${selected ? `${textStatistics.selectedCharacters.toLocaleString()}/` : ""}${textStatistics.characterCount.toLocaleString()}`
      : "";
    return (
      <WorkspacePanelHeader
        ref={headerRef}
        findAction={findAction}
        findOpen={findOpen}
        findInOverflow={findInOverflow}
        actionsLabel="Editor"
        data-testid="text-editor-toolbar"
        data-editor-statistics-overflow={overflow}
        hasTrailingContent={
          (!overflow && !!textStatistics) || otherControlsVisible
        }
        className="@container/editor-header gap-2"
        onActionsOpenChange={setActionsOpen}
        overflowContent={
          overflow && textStatistics ? (
            <div data-editor-statistics-menu>
              <DropdownMenuLabel className="flex items-center justify-between gap-6 font-normal">
                <span className="text-muted-foreground">Words</span>
                <span className="tabular-nums">{words}</span>
              </DropdownMenuLabel>
              <DropdownMenuLabel className="flex items-center justify-between gap-6 font-normal">
                <span className="text-muted-foreground">Characters</span>
                <span className="tabular-nums">{characters}</span>
              </DropdownMenuLabel>
            </div>
          ) : undefined
        }
        trailingContent={
          <>
            <div
              ref={statisticsRef}
              data-testid="text-editor-statistics"
              role="group"
              aria-label={
                textStatistics
                  ? `${words} words, ${characters} characters${selected ? " selected" : ""}`
                  : undefined
              }
              aria-hidden={overflow || !textStatistics || undefined}
              style={
                overflow || !textStatistics
                  ? {
                      position: "absolute",
                      left: 0,
                      visibility: "hidden",
                      pointerEvents: "none",
                    }
                  : undefined
              }
              className="flex w-max shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-muted-foreground tabular-nums"
            >
              {textStatistics && (
                <>
                  <span data-testid="text-word-count">{words} words</span>
                  <span aria-hidden="true" className="text-muted-foreground/60">
                    ·
                  </span>
                  <span data-testid="text-character-count">
                    {characters} chars
                  </span>
                </>
              )}
            </div>
            <div ref={otherControlsRef} className="flex shrink-0 items-center">
              {children}
            </div>
          </>
        }
      >
        <div
          data-editor-type-label
          className="min-w-0 flex-1 truncate text-muted-foreground text-xs"
          title={typeLabel}
        >
          <span className="inline-block">{typeLabel}</span>
        </div>
      </WorkspacePanelHeader>
    );
  }
  const baseName = fileName?.split(/[\\/]/).pop() ?? "";
  const extension = baseName.split(".").pop();
  const typeLabel = fileName
    ? baseName.lastIndexOf(".") > 0 && extension
      ? `${extension.toUpperCase()} file`
      : "File"
    : null;
  const sizeLabel = deleted
    ? "Deleted"
    : fileSize === undefined
      ? "Size unavailable"
      : formatSize(fileSize);
  const info = typeLabel ? `${typeLabel} · ${sizeLabel}` : sizeLabel;
  const hidden = Math.max(0, level - 2);
  return (
    <>
      <div
        ref={probesRef}
        aria-hidden="true"
        inert
        className={toolbarProbesClassName}
      >
        <div className={`w-max ${actionClassName}`}>{children}</div>
        <div
          className={`w-max ${actionClassName} ${hideShortcutKeysClassName}`}
        >
          {children}
        </div>
        <div className="w-max whitespace-nowrap pr-2 text-xs">
          {toolbarContent ?? info}
        </div>
        {controls.map(({ id, probeClassName }) => (
          <div key={id} className={probeClassName} />
        ))}
      </div>
      <WorkspacePanelHeader
        ref={fileHeaderRef}
        trailingContent={
          <div
            className={`${actionClassName} ${level > 0 ? hideShortcutKeysClassName : ""}`}
          >
            {renderControls?.(hidden)}
            {children}
          </div>
        }
        hasTrailingContent={!!children || hidden < controlCount}
        actionsLabel="File"
        actionsMenuClassName={
          level >= 2
            ? "[&_[data-slot=dropdown-menu-item]>svg]:size-3.5"
            : undefined
        }
        onActionsOpenChange={setFileActionsOpen}
        overflowContent={
          level >= 2 ? (
            <>
              <DropdownMenuLabel className="flex items-center gap-2 text-left font-normal text-muted-foreground text-sm">
                {getFileIcon(
                  {
                    type: fileType ?? getFileType(baseName) ?? "other",
                    relativePath: fileName ?? "",
                  },
                  "size-3.5",
                )}
                {toolbarContent ?? info}
              </DropdownMenuLabel>
              {controls.slice(0, hidden).map(({ id, menu }) => (
                <Fragment key={id}>{menu}</Fragment>
              ))}
            </>
          ) : undefined
        }
        as="header"
        role="toolbar"
        aria-label={label}
        className={cn(
          "[&_[data-panel-control-separator]]:mx-1",
          // Keep the gesture space beside the moving controls even after
          // the file label and its auto margin move into the overflow menu.
          level >= 2 && "justify-end [&>[data-panel-header-trailing]]:ml-0",
          level === lastLevel && "[&>[data-panel-header-space]]:shrink",
        )}
      >
        {level < 2 &&
          (toolbarContent ?? (
            <Hint
              content={
                deleted
                  ? "File deleted"
                  : fileSize === undefined
                    ? (typeLabel ?? undefined)
                    : `${typeLabel ? `${typeLabel} · ` : ""}${fileSize.toLocaleString()} bytes`
              }
            >
              <span className="mr-auto min-w-0 truncate pr-2 text-muted-foreground text-xs">
                {info}
              </span>
            </Hint>
          ))}
      </WorkspacePanelHeader>
    </>
  );
}
