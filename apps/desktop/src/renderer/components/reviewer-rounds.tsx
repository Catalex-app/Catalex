import { format } from "date-fns";
import { LayersIcon, PlusIcon } from "lucide-react";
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
import { DialogList } from "@/components/ui/dialog-list";
import { Input } from "@/components/ui/input";
import { invoke } from "@/lib/desktop/core";
import { prepareProjectExit } from "@/lib/project-chat-lifecycle";
import type { ReviewRound, ReviewRoundAction } from "@/lib/reviewer-project";
import { REVIEW_STEPS } from "@/lib/reviewer-workflow";

const titles = {
  create: "New review round",
  list: "Review rounds",
  rename: "Rename review round",
  delete: "Delete review rounds",
};
const carryLabels = [
  ["carryFiles", "Carry over reviewed files"],
  ["carryScales", "Carry over scales"],
] as const;
const defaultCarry = { carryFiles: true, carryScales: true };
const dateLabel = (date: Date) => format(date, "yyyy-MM-dd HH:mm");

function actionButton(
  label: string,
  disabled: boolean,
  action: () => unknown,
  variant: "outline" | "default" | "destructive" = "outline",
) {
  return (
    <Button variant={variant} disabled={disabled} onClick={() => void action()}>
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
  const canDelete =
    selected.length > 0 &&
    !rows.some((row) => row.current && selected.includes(row.id));
  const start = (kind: "list" | "create") => {
    setMode(kind);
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
  const rename = () => {
    if (!one) return;
    setName(one.name);
    setMode("rename");
  };
  const confirm = () => {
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
      setMode("list");
    });
  };

  return (
    <>
      {(["list", "create"] as const).map((kind) => (
        <Button
          key={kind}
          variant="ghost"
          size="icon"
          className="size-5"
          aria-label={titles[kind]}
          title={titles[kind]}
          disabled={kind === "create" && busy}
          onClick={() => start(kind)}
        >
          <span className="flex [&>svg]:size-3">
            {kind === "create" ? <PlusIcon /> : <LayersIcon />}
          </span>
        </Button>
      ))}
      <Dialog
        open={!!mode}
        onOpenChange={(open) => !open && !pending && setMode(null)}
      >
        {mode && (
          <DialogContent>
            <DialogHeader className="space-y-3">
              <DialogIconHeader closeDisabled={pending}>
                {mode === "create" ? <PlusIcon /> : <LayersIcon />}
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
            {(mode === "create" || mode === "rename") && (
              <label htmlFor="review-round-name" className="grid gap-2 text-sm">
                Name
                <Input
                  id="review-round-name"
                  value={name}
                  placeholder={mode === "create" ? suggestedName : undefined}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
            )}
            {mode === "create" && (
              <div className="grid gap-3 text-sm">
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
            {mode === "list" && (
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
                        onChange={() =>
                          setSelected(
                            selected.includes(row.id)
                              ? selected.filter((id) => id !== row.id)
                              : [...selected, row.id],
                          )
                        }
                      />
                      <div className="min-w-0 space-y-1">
                        <p className="break-words text-sm">{row.name}</p>
                        <p className="text-muted-foreground text-xs">
                          {`${dateLabel(new Date(row.createdAt))} · ${row.done} of ${REVIEW_STEPS.length} done`}
                          {row.current && <strong> · Current</strong>}
                        </p>
                      </div>
                    </label>
                  </li>
                ))}
              </DialogList>
            )}
            <DialogFooter>
              {mode === "list" ? (
                <>
                  {actionButton("Delete", locked || !canDelete, () =>
                    setMode("delete"),
                  )}
                  {actionButton("Rename", pending || !one, rename)}
                  {actionButton(
                    "Export",
                    pending || !one || one.current,
                    exportReview,
                  )}
                  {actionButton(
                    "Open",
                    locked || !one || one.current,
                    () => one && switchRound({ type: "open", id: one.id }),
                    "default",
                  )}
                </>
              ) : (
                <>
                  {mode !== "create" &&
                    actionButton("Cancel", pending, () => setMode("list"))}
                  {actionButton(
                    {
                      create: "Create",
                      rename: "Save name",
                      delete: "Delete rounds",
                    }[mode],
                    mode === "rename"
                      ? pending || !name.trim()
                      : locked || (mode === "delete" && !canDelete),
                    confirm,
                    mode === "delete" ? "destructive" : "default",
                  )}
                </>
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
