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
import { prepareProjectExit } from "@/lib/project-chat-lifecycle";
import type { ReviewRound, ReviewRoundAction } from "@/lib/reviewer-project";
import { isTextStage, REVIEW_STEPS } from "@/lib/reviewer-workflow";

const REVIEW_PROGRESS_STAGE_COUNT = REVIEW_STEPS.filter(
  ({ id }) => isTextStage(id) || id === "assessment",
).length;

const titles = {
  create: "New review round",
  list: "Manage review rounds",
  delete: "Delete review rounds",
};
const carryLabels = [
  ["carryFiles", "Reviewed files"],
  ["carryScales", "Scales"],
] as const;
type RoundAction = "Open" | "Rename" | "Export" | "Delete";
const headerLabels = { list: "Review rounds", create: titles.create };
const defaultCarry = { carryFiles: true, carryScales: true };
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
  busy,
  reopen,
}: {
  root: string;
  busy: boolean;
  reopen: () => Promise<void>;
}) {
  const [mode, setMode] = useState<keyof typeof titles | null>(null);
  const [rows, setRows] = useState<ReviewRound[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [roundAction, setRoundAction] = useState<RoundAction | null>(null);
  const [name, setName] = useState("");
  const [suggestedName, setSuggestedName] = useState("");
  const [carry, setCarry] = useState(defaultCarry);
  const [pending, setPending] = useState(false);
  const send = <T,>(action: ReviewRoundAction) =>
    invoke<T>("reviewer_rounds", { projectRoot: root, action });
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
  const switchRound = (action: ReviewRoundAction) =>
    run(async () => {
      await prepareProjectExit();
      await send(action);
      await reopen();
    });
  const one =
    selected.length === 1
      ? rows.find(({ id }) => id === selected[0])
      : undefined;
  const locked = busy || pending;
  const managing = mode === "list";
  const canDelete =
    selected.length > 0 &&
    !rows.some((row) => row.current && selected.includes(row.id));
  const start = (kind: "list" | "create") => {
    setMode(kind);
    setRoundAction(null);
    if (kind === "list") {
      setSelected([]);
      void run(load);
    } else {
      setName("");
      setSuggestedName(dateLabel(new Date()));
      setCarry(defaultCarry);
    }
  };
  const exportReview = () =>
    run(() =>
      invoke("desktop:reviewer:export", { kind: "review", roundId: one?.id }),
    );
  const inactive = one && !one.current;
  const canExport = inactive && !one.missing;
  const actions = [
    { value: "Open", icon: FolderOpenIcon, disabled: locked || !inactive },
    { value: "Rename", icon: PencilIcon, disabled: pending || !one },
    { value: "Export", icon: DownloadIcon, disabled: pending || !canExport },
    {
      value: "Delete",
      icon: Trash2Icon,
      disabled: locked || !canDelete,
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
        return switchRound({ type: "open", id: one.id });
      if (roundAction === "Export") return exportReview();
      if (roundAction === "Delete") return setMode("delete");
    }
    if (mode === "create")
      return switchRound({
        type: "create",
        name: name.trim() || suggestedName,
        ...carry,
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
          disabled={kind === "create" && busy}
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
                {carryLabels.map(([key, label]) => (
                  <label
                    key={key}
                    htmlFor={key}
                    className="flex items-center gap-2"
                  >
                    <Checkbox
                      id={key}
                      checked={carry[key]}
                      onChange={() =>
                        setCarry({ ...carry, [key]: !carry[key] })
                      }
                    />
                    {label}
                  </label>
                ))}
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
                    titles={{ Export: inactive ? one.missing : null }}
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
                  : locked || (mode === "delete" && !canDelete),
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
