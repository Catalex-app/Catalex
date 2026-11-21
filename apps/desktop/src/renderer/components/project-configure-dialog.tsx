import { useEffect, useState } from "react";
import { Settings2Icon } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { formatStorageBytes } from "@/components/settings/storage-settings";
import { invoke } from "@/lib/desktop/core";
import { open } from "@/lib/desktop/dialog";
import { relocateProject } from "@/lib/project-relocation";
import { folderName, useProjectStore } from "@/stores/project-store";
import type { StorageInventory } from "../../main/managed-storage";
import { projectRole, type ProjectRole } from "../../project-role";

type StoredData =
  | { state: "loading" }
  | { state: "none" }
  | { state: "found"; id: string; bytes: number };

/** A project's name, role, folder and stored data. Name and folder can change. */
export function ProjectConfigureDialog({
  project,
  onClose,
}: {
  project: {
    name: string;
    path: string;
    role?: ProjectRole;
    /** Open in a window; its folder cannot change until it is closed. */
    occupied?: boolean;
  } | null;
  onClose: () => void;
}) {
  const renameRecentProject = useProjectStore(
    (state) => state.renameRecentProject,
  );
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<StoredData>({ state: "loading" });
  const role = projectRole(project?.role);

  useEffect(() => {
    if (!project) return;
    setName(project.name);
    setFolder(project.path);
    setError(null);
    setStored({ state: "loading" });
    let cancelled = false;
    // Listing with only this folder marks its stored projects as recent, which
    // matches through the canonical path even when the folder is a symlink.
    invoke<StorageInventory>("desktop:storage:list", {
      recentPaths: [project.path],
    })
      .then((inventory) => {
        if (cancelled) return;
        const match = inventory.projects.find(
          (item) => item.isRecent && item.role === projectRole(project.role),
        );
        setStored(
          match
            ? { state: "found", id: match.id, bytes: match.totalBytes }
            : { state: "none" },
        );
      })
      .catch(() => {
        if (!cancelled) setStored({ state: "none" });
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  const chooseFolder = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Choose Project Folder",
    });
    if (typeof selected === "string") {
      setFolder(selected);
      setError(null);
    }
  };

  const save = async () => {
    if (!project || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Stored data moves with the project before its entry is updated.
      if (folder !== project.path)
        await relocateProject(project.path, role, folder);
      renameRecentProject(folder, project.role, name);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const rowClass =
    "flex min-w-0 items-center justify-between gap-3 px-3 py-2 text-sm";

  return (
    <Dialog
      open={!!project}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="gap-4 rounded-[20px] bg-muted p-4 shadow-2xl sm:max-w-[420px] dark:bg-background"
        overlayClassName="bg-black/10"
        showCloseButton={false}
        data-testid="project-configure-dialog"
        aria-describedby={undefined}
      >
        <DialogHeader className="space-y-3">
          <DialogIconHeader closeDisabled={busy}>
            <Settings2Icon />
          </DialogIconHeader>
          <DialogTitle>Configure Project</DialogTitle>
        </DialogHeader>

        <div className="space-y-2">
          <label
            htmlFor="project-configure-name"
            className="font-semibold text-foreground text-sm"
          >
            Name
          </label>
          <Input
            id="project-configure-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing)
                return;
              event.preventDefault();
              void save();
            }}
            // An empty name goes back to the folder's own name.
            placeholder={folder ? folderName(folder) : undefined}
            className="rounded-lg bg-background shadow-none focus-visible:border-ring focus-visible:shadow-none focus-visible:ring-0 dark:bg-muted"
            autoFocus
          />
        </div>

        <dl
          className="overflow-hidden rounded-xl border border-border/70 bg-background dark:bg-muted"
          data-testid="project-configure-details"
        >
          <div className={`${rowClass} border-sidebar-border border-b`}>
            <dt className="shrink-0 text-muted-foreground">Role</dt>
            <dd>
              <Badge
                variant="outline"
                className={
                  role === "reviewer"
                    ? "border-neutral-600 bg-black text-white"
                    : "border-transparent bg-neutral-200 text-neutral-900"
                }
              >
                {role === "reviewer" ? "Reviewer" : "Author"}
              </Badge>
            </dd>
          </div>
          <div className={`${rowClass} border-sidebar-border border-b`}>
            <dt className="shrink-0 text-muted-foreground">Folder</dt>
            <dd className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 break-all text-right font-mono text-foreground/80 text-xs">
                {folder}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 rounded-lg shadow-none"
                disabled={busy || project?.occupied}
                onClick={() => void chooseFolder()}
              >
                Change
              </Button>
            </dd>
          </div>
          <div className={rowClass}>
            <dt className="shrink-0 text-muted-foreground">Storage</dt>
            <dd className="flex min-w-0 items-center gap-2">
              <span className="tabular-nums">
                {stored.state === "loading"
                  ? "Calculating…"
                  : stored.state === "found"
                    ? formatStorageBytes(stored.bytes)
                    : "Nothing stored"}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 rounded-lg shadow-none"
                onClick={() =>
                  void invoke("open_settings_window", {
                    section: "storage",
                    ...(stored.state === "found" ? { project: stored.id } : {}),
                  }).catch(() => {})
                }
              >
                Manage
              </Button>
            </dd>
          </div>
        </dl>

        {error ? (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            className="rounded-lg"
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
