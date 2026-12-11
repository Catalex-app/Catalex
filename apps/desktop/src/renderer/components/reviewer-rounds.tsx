import { format } from "date-fns";
import {
  DownloadIcon,
  FolderOpenIcon,
  ClockIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogIconHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogActions,
  DialogSectionTitle,
} from "@/components/ui/dialog-actions";
import { DialogList } from "@/components/ui/dialog-list";
import { Input } from "@/components/ui/input";
import { SidebarSectionAction } from "@/components/workspace/sidebar-layout";
import { invoke } from "@/lib/desktop/core";
import type {
  ReviewRound,
  ReviewRoundAction,
  ReviewRoundSwitch,
} from "@/lib/reviewer-project";
import {
  exportReviewRecord,
  flushReviewerWorkflowWrites,
  reviewExportHint,
} from "@/lib/reviewer-workflow";
import { REVIEW_GUIDANCE_STAGES } from "../../reviewer-guidance";

// Optional stages (Free Discussion, Other Comments) do not count toward progress.
const REVIEW_PROGRESS_STAGE_COUNT = REVIEW_GUIDANCE_STAGES.filter(
  ({ optional }) => !optional,
).length;

const titles = {
  create: "New review round",
  list: "Manage review rounds",
  delete: "Delete review rounds",
};
type RoundAction =
  | "Open"
  | "Rename"
  | "Export Full Review"
  | "Export Trace"
  | "Delete";
const headerLabels = { list: "Review rounds", create: titles.create };
const dateLabel = (date: Date) => format(date, "yyyy-MM-dd HH:mm");
const managerLayout =
  "max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto]";

function actionButton(
  label: string,
  disabled: boolean,
  action: () => unknown,
  variant: "outline" | "default" | "destructive" = "outline",
  className?: string,
) {
  return (
    <Button
      type="button"
      variant={variant}
      className={className}
      disabled={disabled}
      onClick={() => void action()}
    >
      {label}
    </Button>
  );
}

export function ReviewerRounds({
  root,
  reviewId,
  switchRound,
}: {
  root: string;
  reviewId: string;
  switchRound: (action: ReviewRoundSwitch) => Promise<void>;
}) {
  const [mode, setMode] = useState<keyof typeof titles | null>(null);
  const [rows, setRows] = useState<ReviewRound[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [roundAction, setRoundAction] = useState<RoundAction | null>(null);
  const [name, setName] = useState("");
  const [suggestedName, setSuggestedName] = useState("");
  const [carryScales, setCarryScales] = useState(true);
  const [pending, setPending] = useState(false);
  const send = <T,>(action: ReviewRoundAction) =>
    invoke<T>("reviewer_rounds", {
      projectRoot: root,
      expectedReviewId: reviewId,
      action,
    });
  const load = async () => setRows(await send<ReviewRound[]>({ type: "list" }));
  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    try {
      await action();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setPending(false);
    }
  };
  const switchTo = (action: ReviewRoundSwitch) =>
    run(async () => {
      await switchRound(action);
      setMode(null);
    });
  const one =
    selected.length === 1
      ? rows.find(({ id }) => id === selected[0])
      : undefined;
  const managing = mode === "list";
  const canDelete =
    selected.length > 0 &&
    !rows.some((row) => row.current && selected.includes(row.id));
  const start = (kind: "list" | "create") => {
    setMode(kind);
    setRoundAction(null);
    if (kind === "list") {
      setSelected([]);
      void run(async () => {
        await flushReviewerWorkflowWrites();
        await load();
      });
    } else {
      setName("");
      setSuggestedName(dateLabel(new Date()));
      setCarryScales(true);
    }
  };
  const inactive = one && !one.current;
  const actions = [
    { value: "Open", icon: FolderOpenIcon, disabled: pending || !inactive },
    { value: "Rename", icon: PencilIcon, disabled: pending || !one },
    {
      value: "Export Full Review",
      icon: DownloadIcon,
      disabled: pending || !one?.progress.hasText,
    },
    { value: "Export Trace", icon: DownloadIcon, disabled: pending || !one },
    {
      value: "Delete",
      icon: Trash2Icon,
      disabled: pending || !canDelete,
      destructive: true,
    },
  ] as const;
  const activeAction = actions.find(({ value }) => value === roundAction);
  const canContinue =
    activeAction &&
    !activeAction.disabled &&
    (roundAction !== "Rename" || name.trim());
  const chooseAction = (action: RoundAction) => {
    if (action === "Rename" && roundAction !== action && one) setName(one.name);
    setRoundAction(action);
  };
  const confirm = () => {
    if (managing) {
      if (!canContinue) return;
      if (roundAction === "Open" && one)
        return switchTo({ type: "open", id: one.id });
      if (
        one &&
        (roundAction === "Export Full Review" || roundAction === "Export Trace")
      )
        return run(async () => {
          if (one.current) await flushReviewerWorkflowWrites();
          await exportReviewRecord(
            roundAction === "Export Trace" ? "trace" : "review",
            reviewId,
            one.id,
          );
        });
      if (roundAction === "Delete") return setMode("delete");
    }
    if (mode === "create")
      return switchTo({
        type: "create",
        name: name.trim() || suggestedName,
        carryScales,
      });
    return run(async () => {
      if (mode === "delete") {
        await send({ type: "delete", ids: selected });
        setSelected([]);
      } else if (one) await send({ type: "rename", id: one.id, name });
      await load();
      setRoundAction(null);
      setMode("list");
    });
  };
  const confirmLabels = {
    create: "Create",
    list: pending ? "Running..." : "Continue",
    delete: "Delete rounds",
  };
  const deleting = mode === "delete" || (managing && roundAction === "Delete");
  const nameInput = (
    <label htmlFor="review-round-name" className="grid gap-2 text-sm">
      Name
      <Input
        id="review-round-name"
        value={name}
        disabled={pending}
        placeholder={mode === "create" ? suggestedName : undefined}
        onChange={(event) => setName(event.target.value)}
      />
    </label>
  );

  return (
    <>
      {(["list", "create"] as const).map((kind) => (
        <SidebarSectionAction
          key={kind}
          icon={kind === "create" ? PlusIcon : ClockIcon}
          aria-label={headerLabels[kind]}
          title={headerLabels[kind]}
          disabled={pending}
          onClick={() => start(kind)}
        />
      ))}
      <Dialog
        open={!!mode}
        onOpenChange={(open) => !open && !pending && setMode(null)}
      >
        {mode && (
          <DialogContent className={managing ? managerLayout : undefined}>
            <DialogHeader className="space-y-3">
              <DialogIconHeader closeDisabled={pending}>
                {mode === "create" ? <PlusIcon /> : <ClockIcon />}
              </DialogIconHeader>
              <DialogTitle>{titles[mode]}</DialogTitle>
              <DialogDescription
                className={mode === "delete" ? undefined : "sr-only"}
              >
                {mode === "delete"
                  ? `Permanently delete the selected rounds (${selected.length})?`
                  : titles[mode]}
              </DialogDescription>
            </DialogHeader>
            {mode === "create" && nameInput}
            {mode === "create" && (
              <div className="grid gap-3 text-sm">
                <DialogSectionTitle>Carry over</DialogSectionTitle>
                <label
                  htmlFor="carryScales"
                  className="flex items-center gap-2"
                >
                  <Checkbox
                    id="carryScales"
                    checked={carryScales}
                    disabled={pending}
                    onChange={() => setCarryScales(!carryScales)}
                  />
                  Scales
                </label>
              </div>
            )}
            {managing && (
              <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
                <div className="space-y-1.5">
                  <DialogSectionTitle>Reviews</DialogSectionTitle>
                  <DialogList className="app-scrollbar max-h-72 overflow-auto rounded-xl border border-border/70 bg-background dark:bg-muted/30">
                    {rows.map((row) => (
                      <li key={row.id}>
                        <label
                          htmlFor={row.id}
                          className="flex w-full cursor-pointer gap-3"
                        >
                          <Checkbox
                            id={row.id}
                            disabled={pending}
                            checked={selected.includes(row.id)}
                            aria-label={row.name}
                            onChange={() => {
                              setRoundAction(null);
                              setSelected(
                                selected.includes(row.id)
                                  ? selected.filter((id) => id !== row.id)
                                  : [...selected, row.id],
                              );
                            }}
                          />
                          <div className="min-w-0 space-y-1">
                            <p className="break-words text-sm">{row.name}</p>
                            <p className="text-muted-foreground text-xs">
                              {`${dateLabel(new Date(row.createdAt))} · ${row.done} of ${REVIEW_PROGRESS_STAGE_COUNT} done`}
                              {row.current && <strong> · Current</strong>}
                            </p>
                          </div>
                        </label>
                      </li>
                    ))}
                  </DialogList>
                </div>
                <div className="space-y-1.5">
                  <DialogSectionTitle>Actions</DialogSectionTitle>
                  <DialogActions
                    actions={actions}
                    titles={
                      one && {
                        "Export Full Review": reviewExportHint(
                          "review",
                          one.progress,
                        ),
                      }
                    }
                    selected={roundAction}
                    onSelect={chooseAction}
                    announceSelection
                  />
                </div>
                {roundAction === "Rename" && nameInput}
              </div>
            )}
            <DialogFooter>
              {mode === "delete" &&
                actionButton("Cancel", pending, () => setMode("list"))}
              {actionButton(
                confirmLabels[mode],
                managing
                  ? !canContinue
                  : pending || (mode === "delete" && !canDelete),
                confirm,
                deleting ? "destructive" : "default",
                managing ? "rounded-lg" : undefined,
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
