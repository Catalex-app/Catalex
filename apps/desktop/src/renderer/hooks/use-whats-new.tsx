import { useCallback, useEffect, useState } from "react";
import { NewspaperIcon } from "lucide-react";
import { toast } from "sonner";
import { MarkdownRenderer } from "@/components/agent-chat/markdown-renderer";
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
const linkStyle =
  "text-muted-foreground text-xs hover:text-foreground hover:underline";

export async function announceVersion(
  version: string,
  show: (version: string, body: string) => void,
) {
  const previous = useSettingsStore.getState().lastSeenVersion;
  if (previous === version) return;
  if (previous) {
    const body = await getReleaseNotes(true);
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
    body?: string | null;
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

  async function load(version: string) {
    const pending = { version };
    setNotes(pending);
    setVisible(true);
    const body = await getReleaseNotes().catch(() => null);
    setNotes((current) =>
      current === pending ? { version, body: body ?? null } : current,
    );
  }

  return {
    load,
    dialog: (
      <Dialog open={visible} onOpenChange={setVisible}>
        <DialogContent
          size="wide"
          aria-describedby={undefined}
          className="max-h-[80svh] grid-rows-[auto_minmax(0,1fr)_auto]"
        >
          <DialogHeader className="space-y-3">
            <DialogIconHeader>
              <NewspaperIcon />
            </DialogIconHeader>
            <DialogTitle>What's new in Catalex {notes?.version}</DialogTitle>
          </DialogHeader>
          <div className="min-w-0 overflow-auto text-sm">
            {notes?.body === undefined ? (
              "Loading…"
            ) : notes.body === null ? (
              <>
                Couldn't load the release notes.{" "}
                <button
                  type="button"
                  className={linkStyle}
                  onClick={() =>
                    void open(
                      `${releases}/tag/v${encodeURIComponent(notes.version)}`,
                    )
                  }
                >
                  View on GitHub
                </button>
              </>
            ) : (
              <MarkdownRenderer content={notes.body} onExternalLink={open} />
            )}
          </div>
          <DialogFooter>
            <button
              type="button"
              className={linkStyle}
              onClick={() => void open(releases)}
            >
              All releases
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
  };
}
