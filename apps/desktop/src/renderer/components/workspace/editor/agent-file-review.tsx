import { ShortcutKeys } from "@/components/ui/kbd";
import { formatKeyboardShortcutParts } from "@/lib/keyboard-shortcuts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { getAssetUrl } from "@/lib/project-files";
import { stat } from "@/lib/desktop/fs";
import { type ProjectFile } from "@/stores/document-store";
import {
  type ProposedChange,
  useProposedChangesStore,
  settleFileReview,
} from "@/stores/proposed-changes-store";
import { FilePanelHeader, formatSize } from "./file-panel-header";
import { FileVersionPane } from "./file-version-pane";

function AssetPane({
  file,
  label,
  actions,
  reviewedSize,
  wholeFile,
}: {
  wholeFile?: boolean;
  reviewedSize?: number | null;
  file: ProjectFile;
  label: string;
  actions: ReactNode;
}) {
  const [size, setSize] = useState<number>();
  useEffect(() => {
    if (reviewedSize != null) return;
    let cancelled = false;
    setSize(undefined);
    void stat(file.absolutePath)
      .then((info) => {
        if (!cancelled) setSize(info.size);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [file.absolutePath, reviewedSize]);
  return (
    <FileVersionPane
      path={file.relativePath}
      label={`${label} file`}
      previewUrl={file.type === "image" ? getAssetUrl(file.absolutePath) : null}
      pdfSource={wholeFile ? undefined : { absolutePath: file.absolutePath }}
      size={reviewedSize ?? size}
      actions={actions}
      emptyDescription="Accept or reject the complete file."
    />
  );
}

export function useFileDecisionShortcut(
  enabled: boolean,
  decide: (accept: boolean) => void,
  shouldHandle?: (target: EventTarget | null) => boolean,
) {
  useEffect(() => {
    if (!enabled) return;
    const handle = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.repeat
      )
        return;
      if (
        (event.target instanceof Element &&
          event.target.closest(
            'input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]',
          )) ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      )
        return;
      if (shouldHandle && !shouldHandle(event.target)) return;
      const key = event.key.toLowerCase();
      if (key !== "n" && key !== "y") return;
      event.preventDefault();
      event.stopPropagation();
      void decide(key === "y");
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [enabled, decide, shouldHandle]);
}

/** Whole-file decisions use the same atomic draft transaction as text edits. */
export function AgentFileReview({
  file,
  change,
  viewer,
  children,
  shouldHandleShortcut,
}: {
  file: ProjectFile | null;
  change: ProposedChange | null;
  viewer?: ReactNode;
  shouldHandleShortcut?: (target: EventTarget | null) => boolean;
  children?: (panes: { current: ReactNode; incoming: ReactNode }) => ReactNode;
}) {
  const review = useProposedChangesStore((s) => s.workspaceReview);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const retainedIncoming = useRef<ReactNode>(null);
  useEffect(() => {
    setError(null);
  }, [change?.id]);
  const deleted = change?.workspaceChangeKind === "deleted";
  const added = change?.workspaceChangeKind === "added";
  const decide = async (accept: boolean) => {
    if (!change || !file || pending || review?.isApplying) return;
    setPending(true);
    setError(null);
    try {
      await settleFileReview(change.id, accept);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setPending(false);
    }
  };
  useFileDecisionShortcut(
    !!change && !pending && !review?.isApplying,
    decide,
    shouldHandleShortcut,
  );
  const currentPath =
    change?.sourceAbsolutePath ??
    `${review?.session.projectRoot}/${change?.oldFilePath ?? change?.filePath}`;
  const asset = (path: string, relativePath: string): ProjectFile => ({
    ...file!,
    id: path,
    absolutePath: path,
    relativePath,
    name: relativePath.split("/").pop() ?? relativePath,
    dataUrl: undefined,
    content: undefined,
    isDirty: false,
  });
  const action = (accept: boolean) => (
    <button
      type="button"
      disabled={pending || review?.isApplying}
      onClick={() => void decide(accept)}
      className={`flex h-7 items-center gap-1 rounded-md px-2.5 font-medium text-white text-xs transition-colors disabled:cursor-wait disabled:opacity-60 ${accept ? "bg-[#36ad5e] hover:bg-[#2f9852]" : "bg-[#ef4444] hover:bg-[#dc3e3e]"}`}
      aria-label={
        accept
          ? deleted
            ? "Accept deletion"
            : "Accept"
          : deleted
            ? "Keep file"
            : "Reject"
      }
    >
      {accept
        ? deleted
          ? "Accept deletion"
          : "Accept"
        : deleted
          ? "Keep file"
          : "Reject"}
      <ShortcutKeys
        variant="on-color"
        keys={formatKeyboardShortcutParts(accept ? "Mod+KeyY" : "Mod+KeyN")}
      />
    </button>
  );
  const notice =
    change?.outsideHistory || change?.requiresExplicitReview ? (
      <span
        role="note"
        title={
          change.fileSizeLimitBytes
            ? `History excludes files over ${formatSize(change.fileSizeLimitBytes)}`
            : undefined
        }
        className="mx-1.5 whitespace-nowrap text-[11px] text-muted-foreground"
      >
        {added ? "Outside History" : "Cannot undo in Rewind"}
      </span>
    ) : null;
  const current =
    !change || !file ? null : (
      <AssetPane
        key={`${change.id}:current`}
        file={asset(
          added ? change.absolutePath : currentPath,
          change.oldFilePath ?? change.filePath,
        )}
        wholeFile={change.outsideHistory}
        reviewedSize={added ? change.newSizeBytes : change.oldSizeBytes}
        label={added ? "Proposed" : deleted ? "To be deleted" : "Current"}
        actions={
          <>
            {(added || deleted) && notice}
            {action(false)}
            {(added || deleted) && action(true)}
          </>
        }
      />
    );
  const incoming =
    !change || !file || added || deleted ? null : (
      <AssetPane
        key={`${change.id}:incoming`}
        file={asset(change.absolutePath, change.newFilePath ?? change.filePath)}
        wholeFile={change.outsideHistory}
        reviewedSize={change.newSizeBytes}
        label="Proposed"
        actions={
          <>
            {notice}
            {action(true)}
          </>
        }
      />
    );
  if (incoming) retainedIncoming.current = incoming;
  return (
    <>
      {change && (error || review?.settlementError) && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-destructive text-sm"
        >
          {error || review?.settlementError}
        </p>
      )}
      {viewer && change && file && (
        <FilePanelHeader
          fileName={file.relativePath}
          fileSize={change.newSizeBytes ?? change.oldSizeBytes ?? undefined}
        >
          {notice}
          {action(false)}
          {action(true)}
        </FilePanelHeader>
      )}
      {viewer}
      {children?.({
        current,
        incoming:
          incoming ??
          (retainedIncoming.current ? (
            <div aria-hidden className="pointer-events-none h-full">
              {retainedIncoming.current}
            </div>
          ) : null),
      })}
    </>
  );
}
