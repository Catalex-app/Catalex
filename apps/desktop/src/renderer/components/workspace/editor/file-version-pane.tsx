import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  FileIcon,
  FileTextIcon,
  LoaderCircleIcon,
  Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { invoke } from "@/lib/desktop/core";
import {
  openPdfSource,
  releasePdfSource,
  type PdfSource,
} from "@/lib/mupdf/pdf-source";
import { getFileType } from "@/lib/project-files";
import { PdfPreview } from "../preview/pdf-preview";
import { FilePanelHeader, formatSize } from "./file-panel-header";
import { ImagePanelHeader } from "./image-panel-header";
import { useImageZoom } from "./use-image-zoom";

type PdfVersionSource =
  | { absolutePath: string }
  | {
      projectRoot: string;
      choice: "ancestor" | "current" | "incoming";
      expectedVersion: string;
    };

/** Shared whole-file pane for Git conflicts and agent draft decisions. */
export function FileVersionPane({
  path,
  label,
  previewUrl,
  size,
  text = null,
  deleted = false,
  pdfSource,
  active = true,
  actions,
  children,
  emptyDescription = "Accept keeps the complete file.",
}: {
  path: string;
  label: string;
  previewUrl?: string | null;
  size?: number;
  text?: string | null;
  deleted?: boolean;
  pdfSource?: PdfVersionSource;
  active?: boolean;
  actions: ReactNode;
  children?: ReactNode;
  emptyDescription?: string;
}) {
  const pdfKey = JSON.stringify([path, pdfSource]);
  return (
    <section
      aria-label={label}
      data-workspace-review-surface=""
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-card"
    >
      {!deleted && pdfSource && getFileType(path) === "pdf" ? (
        <PdfVersionPreview
          key={pdfKey}
          sourceKey={pdfKey}
          path={path}
          source={pdfSource}
          active={active}
          size={size}
          actions={actions}
        >
          {children}
        </PdfVersionPreview>
      ) : previewUrl ? (
        <ConflictImagePreview
          key={previewUrl}
          src={previewUrl}
          alt={`${label} of ${path}`}
          fileSize={size}
          actions={actions}
        >
          {children}
        </ConflictImagePreview>
      ) : (
        <>
          <FilePanelHeader fileName={path} fileSize={size} deleted={deleted}>
            {actions}
          </FilePanelHeader>
          {children}
          <div className="min-h-0 flex-1 overflow-auto">
            {deleted ? (
              <div className="flex h-full min-h-32 flex-col items-center justify-center gap-3 p-4 text-center text-muted-foreground">
                <Trash2Icon className="size-8" />
                <p className="text-sm">Deleted in this version</p>
              </div>
            ) : text !== null ? (
              <pre className="min-h-full whitespace-pre-wrap break-words p-4 font-mono text-sm">
                {text || "Empty file"}
              </pre>
            ) : (
              <div className="flex h-full min-h-32 flex-col items-center justify-center gap-3 p-4 text-center text-muted-foreground">
                <FileIcon className="size-8" />
                <p className="text-sm">No preview available</p>
                <p className="text-xs">{emptyDescription}</p>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function PdfVersionPreview({
  sourceKey,
  path,
  source,
  active,
  size,
  actions,
  children,
}: {
  sourceKey: string;
  path: string;
  source: PdfVersionSource;
  active: boolean;
  size?: number;
  actions: ReactNode;
  children?: ReactNode;
}) {
  const [pdf, setPdf] = useState<PdfSource | null>(null);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const absolutePath = "absolutePath" in source ? source.absolutePath : null;
  const projectRoot = "projectRoot" in source ? source.projectRoot : null;
  const choice = "choice" in source ? source.choice : null;
  const expectedVersion =
    "expectedVersion" in source ? source.expectedVersion : null;
  useEffect(() => {
    setPdf(null);
    setFailed(false);
    if (!active) return;
    let canceled = false;
    let opened: PdfSource | null = null;
    const read = absolutePath
      ? openPdfSource(absolutePath)
      : invoke<string>("git_panel_conflict_file_bytes", {
          projectRoot,
          filePath: path,
          choice,
          expectedVersion,
        }).then((base64) =>
          Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
        );
    void read
      .then((data) => {
        if (canceled) return releasePdfSource(data);
        opened = data;
        setPdf(data);
      })
      .catch(() => {
        if (!canceled) setFailed(true);
      });
    return () => {
      canceled = true;
      releasePdfSource(opened);
    };
  }, [absolutePath, projectRoot, path, choice, expectedVersion, active, retry]);
  return (
    <PdfPreview
      standalonePdfData={pdf}
      standaloneRootFileId={`file-version:${sourceKey}`}
      isolatedSnapshot
      aiEnabled={false}
      editorVisible={false}
      versionPanel={{
        actions,
        details: `PDF file · ${size === undefined ? "Size unavailable" : formatSize(size)}`,
        beforePages: children,
        renderStatus: (openFailed) => {
          const error = failed || openFailed;
          return (
            <div
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto bg-muted/30 p-4 text-center text-muted-foreground"
              role={error ? "alert" : "status"}
            >
              {error ? (
                <>
                  <FileTextIcon className="size-6" />
                  <p className="text-sm">Could not load this PDF</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    Retry PDF
                  </Button>
                </>
              ) : (
                <>
                  <LoaderCircleIcon className="size-5 animate-spin motion-reduce:animate-none" />
                  <p className="text-sm">Loading PDF…</p>
                </>
              )}
            </div>
          );
        },
      }}
    />
  );
}

function ConflictImagePreview({
  src,
  alt,
  fileSize,
  children,
  actions,
}: {
  actions: ReactNode;
  src: string;
  alt: string;
  fileSize?: number;
  children?: ReactNode;
}) {
  const [scale, setScale] = useState(1);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const zoom = useImageZoom({
    viewportRef,
    imageRef,
    sourceKey: src,
    scale,
    onScaleChange: setScale,
    base: "contain",
  });
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ImagePanelHeader
        scale={zoom.displayScale}
        onScaleChange={zoom.changeScale}
        fitMode={zoom.fitMode}
        onFitModeChange={zoom.changeFitMode}
        fileSize={fileSize}
        actions={actions}
      />
      {children}
      <div
        ref={viewportRef}
        data-workspace-content-surface=""
        className="app-scrollbar min-h-0 flex-1 overflow-auto bg-muted/50 p-4"
      >
        <div
          className="flex items-center justify-center"
          style={{
            width: Math.max(zoom.width, zoom.viewportWidth),
            height: Math.max(zoom.height, zoom.viewportHeight),
            margin: "0 auto",
          }}
        >
          <img
            ref={imageRef}
            src={src}
            alt={alt}
            className="max-w-none object-contain"
            style={{
              width: zoom.width || "100%",
              height: zoom.height || "auto",
            }}
          />
        </div>
      </div>
    </div>
  );
}
