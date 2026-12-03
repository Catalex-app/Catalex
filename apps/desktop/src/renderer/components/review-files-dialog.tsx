import { useEffect, useState } from "react";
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
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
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
import { cn } from "@/lib/utils";

const boxClass =
  "overflow-hidden rounded-xl border border-border/70 bg-background dark:bg-muted";

/** `supplementary/proofs/full.pdf` as its name and its folder. */
function splitPath(path: string) {
  const slash = path.lastIndexOf("/");
  return { name: path.slice(slash + 1), folder: path.slice(0, slash + 1) };
}

function ReviewFileRow({
  path,
  main,
  separated,
  missing,
  disabled,
  onStep,
  onRemove,
}: {
  path: string;
  /** The first file under review: the main paper. */
  main: boolean;
  /** Draws the line that sets the main paper apart from the files below. */
  separated: boolean;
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
  } = useSortable({ id: path, disabled });
  const { name, folder } = splitPath(path);
  return (
    <li
      ref={setNodeRef}
      data-review-file={path}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "relative flex min-w-0 items-center gap-1 px-1.5 py-1 text-sm",
        separated && !isDragging && "border-sidebar-border border-b",
        isDragging &&
          "z-10 rounded-md bg-background shadow-sm ring-1 ring-ring ring-inset dark:bg-muted",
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
      {main ? (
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

/**
 * Adds, removes and orders the PDFs under review. The first is the main
 * paper: it carries the Main tag and a line sets it apart from the rest.
 * Shown when a review has no files yet and from the Guided file list.
 */
export function ReviewFilesDialog({
  fileRefresh: { refreshing, refresh },
  open,
  pdfs,
  selected,
  onSave,
  onClose,
}: {
  fileRefresh: ReturnType<typeof useSidebarFileRefresh>;
  open: boolean;
  /** Project-relative paths of the PDFs in the project. */
  pdfs: readonly string[];
  /** The saved files under review; one may no longer exist. */
  selected: readonly string[];
  /** Rejects with the reason when the files cannot be saved. */
  onSave: (files: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const [order, setOrder] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  // Start from the saved files each time the popup opens. A project with a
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
    if (busy || !order.length) return;
    if (unchanged) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(order);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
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
        <DialogHeader className="space-y-3">
          <DialogIconHeader
            closeDisabled={busy}
            afterIcon={
              <Hint content="Refresh files">
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Refresh files"
                  className="mr-auto cursor-pointer text-muted-foreground motion-safe:disabled:[&_svg]:animate-spin"
                  disabled={refreshing}
                  onClick={refresh}
                >
                  <RefreshCwIcon aria-hidden="true" />
                </Button>
              </Hint>
            }
          >
            <FilesIcon />
          </DialogIconHeader>
          <DialogTitle>Files to Review</DialogTitle>
        </DialogHeader>

        {/* Without min-w-0 a long file name widens the popup. */}
        <div className="app-scrollbar -m-1 min-h-0 min-w-0 space-y-2 overflow-y-auto p-1">
          {pdfs.length || order.length ? (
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
                  <ol aria-label="Files to review" className={boxClass}>
                    {order.map((path, index) => (
                      <ReviewFileRow
                        key={path}
                        path={path}
                        main={index === 0}
                        separated={index === 0 && order.length > 1}
                        missing={!pdfs.includes(path)}
                        disabled={busy}
                        onStep={(direction) => step(path, direction)}
                        onRemove={() =>
                          setOrder((current) =>
                            current.filter((item) => item !== path),
                          )
                        }
                      />
                    ))}
                  </ol>
                ) : null}
              </SortableContext>
              {addable.length ? (
                <SearchablePicker
                  label="Add file"
                  placeholder="Add file"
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

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="rounded-lg bg-background shadow-none dark:bg-muted"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            className="rounded-lg"
            disabled={busy || !order.length}
            onClick={() => void save()}
          >
            {busy ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
