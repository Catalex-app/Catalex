import { useCallback, useEffect, useState } from "react";
import { ExternalLinkIcon, NewspaperIcon } from "lucide-react";
import { toast } from "sonner";
import { MarkdownRenderer } from "@/components/agent-chat/markdown-renderer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogIconHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getVersion } from "@/lib/desktop/app";
import { open } from "@/lib/desktop/shell";
import { getReleaseNotes } from "@/lib/desktop/updater";
import { useSettingsStore } from "@/stores/settings-store";

const releases = "https://github.com/Catalex-app/Catalex/releases";

export async function announceVersion(
  version: string,
  show: (version: string, body: string) => void,
) {
  const previous = useSettingsStore.getState().lastSeenVersion;
  if (previous === version) return;
  if (previous) {
    const body = await getReleaseNotes();
    // Main already attempted this launch, possibly before a renderer reload.
    if (body === undefined) return;
    if (body) {
      toast.info(`Catalex updated to ${version}`, {
        action: { label: "What's new", onClick: () => show(version, body) },
      });
    }
  }
  useSettingsStore.setState({ lastSeenVersion: version });
}

export function useWhatsNew(announce = false) {
  const [visible, setVisible] = useState(false);
  const [notes, setNotes] = useState<{
    version: string;
    body: string;
  } | null>(null);
  const show = useCallback((version: string, body: string) => {
    setNotes({ version, body });
    setVisible(true);
  }, []);
  useEffect(() => {
    if (!announce) return;
    let active = true;
    void getVersion()
      .then((version) => (active ? announceVersion(version, show) : undefined))
      .catch(() => {
        /* Leave transient failures unseen until the next launch. */
      });
    return () => {
      active = false;
    };
  }, [announce, show]);

  return (
    <Dialog open={visible} onOpenChange={setVisible}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[min(40rem,calc(100svh-2rem))] grid-rows-[auto_minmax(0,1fr)_auto]"
      >
        <DialogHeader className="space-y-3">
          <DialogIconHeader>
            <NewspaperIcon />
            <span className="font-medium text-foreground text-sm">
              {notes?.version}
            </span>
          </DialogIconHeader>
          <DialogTitle>What's new</DialogTitle>
        </DialogHeader>
        <div className="app-scrollbar min-h-0 min-w-0 overflow-y-auto rounded-xl border border-border/70 bg-background px-3 py-2 text-sm dark:bg-muted">
          <MarkdownRenderer content={notes?.body ?? ""} onExternalLink={open} />
        </div>
        <DialogFooter className="gap-2 sm:justify-end">
          <Button
            type="button"
            variant="outline"
            className="rounded-lg"
            onClick={() => void open(releases)}
          >
            All releases
            <ExternalLinkIcon />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
