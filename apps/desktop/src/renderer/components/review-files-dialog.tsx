import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  FilesIcon,
  GripVerticalIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import type { useSidebarFileRefresh } from "./workspace/sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogIconHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PdfFileIcon } from "@/components/ui/pdf-file-icon";
import { SearchablePicker } from "@/components/ui/searchable-picker";
import { open as openFilePicker } from "@/lib/desktop/dialog";
import { isNativeDropPointInsideElement } from "@/lib/desktop/native-drop";
import { getCurrentWebview } from "@/lib/desktop/webview";
import { cn } from "@/lib/utils";
import { useDocumentStore } from "@/stores/document-store";

const boxClass =
  "h-9 overflow-hidden rounded-xl border border-border/70 bg-background dark:bg-muted";

/** `supplementary/proofs/full.pdf` as its name and its folder. */
function splitPath(path: string) {
  const slash = path.lastIndexOf("/");
  return { name: path.slice(slash + 1), folder: path.slice(0, slash + 1) };
}

function ReviewFileRow({
  path,
  missing,
  disabled,
  onStep,
  onRemove,
}: {
  path: string;
  missing: boolean;
  disabled: boolean;
  onStep: (direction: -1 | 1) => void;
  onRemove: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
    newIndex,
  } = useSortable({ id: path, disabled });
  const { name, folder } = splitPath(path);
  return (
    <li
      ref={setNodeRef}
      data-review-file={path}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        boxClass,
        "relative flex min-w-0 items-center gap-1 px-1.5 py-1 text-sm",
        isDragging && "z-10 shadow-sm ring-1 ring-ring ring-inset",
      )}
    >
      <Button
        ref={setActivatorNodeRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Move ${path}`}
        disabled={disabled}
        className="size-6 shrink-0 cursor-grab touch-none p-1 text-muted-foreground active:cursor-grabbing"
        {...attributes}
        {...listeners}
        onKeyDown={(event) => {
          if (isDragging) return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          event.stopPropagation();
          onStep(event.key === "ArrowUp" ? -1 : 1);
        }}
      >
        <GripVerticalIcon className="size-3.5" aria-hidden="true" />
      </Button>
      <span className="w-5 shrink-0 text-center text-muted-foreground text-xs tabular-nums">
        {newIndex + 1}
      </span>
      <PdfFileIcon className="size-4 shrink-0 text-muted-foreground" />
      {/* The name comes first so a long folder is what gets cut short. */}
      <span className="flex min-w-0 flex-1 items-baseline gap-2" title={path}>
        <span
          className={cn(
            "truncate",
            missing && "text-muted-foreground line-through",
          )}
        >
          {name}
        </span>
        {folder ? (
          <span className="min-w-8 flex-1 truncate text-muted-foreground text-xs">
            {folder}
          </span>
        ) : null}
      </span>
      {missing ? (
        <span className="shrink-0 text-muted-foreground text-xs">Missing</span>
      ) : null}
      {newIndex === 0 ? (
        <Badge variant="secondary" className="shrink-0 px-1 py-0 text-[10px]">
          Main
        </Badge>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Remove ${path}`}
        disabled={disabled}
        className="size-6 shrink-0 p-1 text-muted-foreground"
        onClick={onRemove}
      >
        <XIcon className="size-3.5" aria-hidden="true" />
      </Button>
    </li>
  );
}

type ReviewFilesFormProps = {
  fileRefresh: ReturnType<typeof useSidebarFileRefresh>;
  /** Project-relative paths of the PDFs in the project. */
  pdfs: readonly string[];
  /** The saved files under review; one may no longer exist. */
  selected: readonly string[];
  /** Rejects with the reason when the files cannot be saved. */
  onSave: (files: string[]) => Promise<void>;
};

export function ReviewFilesDialog({
  open,
  onClose,
  ...props
}: ReviewFilesFormProps & {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <ReviewFilesForm {...props} open={open} onClose={onClose}>
      {(form, busy) => (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!next && !busy) onClose();
          }}
        >
          <DialogContent
            className="max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto]"
            data-testid="review-files-dialog"
            aria-describedby={undefined}
          >
            {form}
          </DialogContent>
        </Dialog>
      )}
    </ReviewFilesForm>
  );
}

export function ReviewFilesForm({
  fileRefresh: { refreshing, refresh },
  open = true,
  pdfs,
  selected,
  onSave,
  onClose,
  children,
}: ReviewFilesFormProps & {
  open?: boolean;
  onClose?: () => void;
  children?: (form: ReactNode, busy: boolean) => ReactNode;
}) {
  const [draftOrder, setOrder] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importing, startImport] = useTransition();
  const [prefill, setPrefill] = useState(true);
  const dropTarget = useRef<HTMLDivElement>(null);
  const inline = !onClose;
  const order = inline
    ? draftOrder.filter((path) => pdfs.includes(path))
    : draftOrder;
  const empty = !pdfs.length && !order.length;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  // Start from the saved files when the form opens. A project with a
  // single PDF has only one possible first choice.
  // File lists refresh while open; the unsaved order must survive that.
  useEffect(() => {
    if (!open) return;
    setOrder(
      selected.length ? [...selected] : pdfs.length === 1 ? [...pdfs] : [],
    );
    setQuery("");
    setBusy(false);
    setError(null);
  }, [open]);

  const singlePdf = inline && pdfs.length === 1 ? pdfs[0] : undefined;
  useEffect(() => {
    if (prefill && singlePdf)
      setOrder((current) =>
        current.includes(singlePdf) ? current : [singlePdf],
      );
  }, [prefill, singlePdf]);

  const importPdfs = useCallback(
    (pick: () => string[] | Promise<string[] | null>) =>
      startImport(async () => {
        setError(null);
        try {
          const { projectRoot } = useDocumentStore.getState();
          const paths = (await pick())?.filter((path) => /\.pdf$/i.test(path));
          const documents = useDocumentStore.getState();
          if (!paths?.length || documents.projectRoot !== projectRoot) return;
          const imported = await documents.importFiles(paths);
          setOrder((current) => [...new Set([...current, ...imported])]);
        } catch (failure) {
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
        }
      }),
    [],
  );
  useEffect(() => {
    if (!inline || !empty || importing) return;
    const unlisten = getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (
          payload.type === "drop" &&
          isNativeDropPointInsideElement(payload.position, dropTarget.current)
        )
          importPdfs(() => payload.paths);
      })
      .catch(() => undefined);
    return () => {
      void unlisten.then((stop) => stop?.());
    };
  }, [inline, empty, importing, importPdfs]);

  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const addable = pdfs
    .filter((path) => !order.includes(path))
    .sort((a, b) => a.localeCompare(b));
  const options = addable
    .filter((path) => words.every((word) => path.toLowerCase().includes(word)))
    .map((path) => {
      const { name, folder } = splitPath(path);
      return { value: path, label: name, description: folder || undefined };
    });
  const unchanged =
    order.length === selected.length &&
    order.every((path, index) => path === selected[index]);

  const step = (path: string, direction: -1 | 1) =>
    setOrder((current) => {
      const index = current.indexOf(path);
      const target = index + direction;
      return target < 0 || target >= current.length
        ? current
        : arrayMove(current, index, target);
    });

  const save = async () => {
    if (busy || importing || !order.length) return;
    if (onClose && unchanged) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(order);
      onClose?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <>
      <DialogHeader className={cn("space-y-3", inline && "text-left")}>
        <DialogIconHeader closeDisabled={busy} showCloseButton={!inline}>
          <FilesIcon />
        </DialogIconHeader>
        {inline ? (
          <h1 className="font-semibold text-lg leading-none">
            Files to Review
          </h1>
        ) : (
          <DialogTitle>Files to Review</DialogTitle>
        )}
      </DialogHeader>

      {/* Without min-w-0 a long file name widens the popup. */}
      <div className="app-scrollbar -m-1 min-h-0 min-w-0 space-y-2 overflow-y-auto p-1">
        {!empty ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis]}
            onDragEnd={({ active, over }) => {
              if (over && active.id !== over.id)
                setOrder((current) =>
                  arrayMove(
                    current,
                    current.indexOf(String(active.id)),
                    current.indexOf(String(over.id)),
                  ),
                );
            }}
          >
            <SortableContext
              items={order}
              strategy={verticalListSortingStrategy}
            >
              {order.length ? (
                <ol aria-label="Files to review" className="space-y-2">
                  {order.map((path) => (
                    <ReviewFileRow
                      key={path}
                      path={path}
                      missing={!pdfs.includes(path)}
                      disabled={busy}
                      onStep={(direction) => step(path, direction)}
                      onRemove={() => {
                        if (inline) setPrefill(false);
                        setOrder((current) =>
                          current.filter((item) => item !== path),
                        );
                      }}
                    />
                  ))}
                </ol>
              ) : null}
            </SortableContext>
            {addable.length ? (
              <SearchablePicker
                label="Add file"
                placeholder="Add file"
                inputClassName={cn(boxClass, "[&+button]:inset-y-1")}
                query={query}
                onQueryChange={setQuery}
                options={options}
                disabled={busy}
                onSelect={(path) => {
                  setOrder((current) => [...current, path]);
                  setQuery("");
                }}
              />
            ) : null}
          </DndContext>
        ) : inline ? (
          <div
            ref={dropTarget}
            className="grid justify-items-center gap-2 rounded-xl border border-muted-foreground/60 border-dashed p-4 text-center text-muted-foreground text-sm"
          >
            <p className="flex items-center gap-1.5">
              <PdfFileIcon aria-hidden="true" className="size-4" />
              <span>No PDF in this project yet</span>
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={importing}
              onClick={() =>
                importPdfs(() =>
                  openFilePicker({
                    multiple: true,
                    filters: [{ name: "PDF", extensions: ["pdf"] }],
                  }),
                )
              }
            >
              <PlusIcon aria-hidden="true" /> Add PDF
            </Button>
            <p>or drag and drop</p>
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            No PDF files in this project.
          </p>
        )}
        {error ? (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <DialogFooter
        className={cn(
          "grid grid-cols-[1fr_auto] items-center justify-items-end",
          !inline && "min-[320px]:grid-cols-[1fr_auto_auto]",
        )}
      >
        <Button
          size="sm"
          variant="ghost"
          className={cn(
            "justify-self-start text-muted-foreground motion-safe:disabled:[&_svg]:animate-spin",
            !inline && "col-span-2 min-[320px]:col-span-1",
          )}
          disabled={refreshing}
          onClick={refresh}
        >
          <RefreshCwIcon aria-hidden="true" /> Refresh
        </Button>
        {onClose && (
          <Button
            type="button"
            variant="outline"
            className="rounded-lg bg-background shadow-none dark:bg-muted"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
        )}
        <Button
          type="button"
          className="rounded-lg"
          disabled={busy || importing || !order.length}
          onClick={() => void save()}
        >
          {busy ? "Saving..." : inline ? "Start Review" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
  return children ? children(form, busy) : form;
}
