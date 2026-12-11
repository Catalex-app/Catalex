import { Transaction } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import type { ExternalFileBuffer } from "@/lib/external-file-changes";

export function externalReviewEdited(update: ViewUpdate) {
  return (
    update.transactions.some(
      (tr) => tr.annotation(Transaction.addToHistory) !== false,
    ) &&
    (update.docChanged ||
      update.transactions.some(
        (tr) => tr.isUserEvent("accept") || tr.isUserEvent("revert"),
      ))
  );
}

export function ExternalFileReviewBar({
  change,
  content,
  disabled,
  error,
  onSettle,
  getReviewedContent,
}: {
  change: NonNullable<ExternalFileBuffer["externalChange"]>;
  content: string;
  disabled: boolean;
  error: string | null;
  onSettle: (content: string | null) => Promise<void>;
  getReviewedContent: () => string | undefined;
}) {
  return (
    <div
      data-external-file-review="true"
      className="flex flex-wrap items-center gap-2 border-border border-b bg-muted/50 px-3 py-2 text-sm"
    >
      <span className="mr-auto font-medium">
        {change.disk === null ? "File deleted on disk" : "File changed on disk"}
      </span>
      <span className="text-muted-foreground text-xs">
        Your text is preserved. Autosave is paused.
      </span>
      <button
        type="button"
        disabled={disabled}
        className="rounded border px-2 py-1 hover:bg-background"
        onClick={() => void onSettle(content)}
      >
        {change.disk === null ? "Restore my file" : "Keep my version"}
      </button>
      <button
        type="button"
        disabled={disabled}
        className="rounded border px-2 py-1 hover:bg-background"
        onClick={() => void onSettle(change.disk)}
      >
        {change.disk === null ? "Close deleted file" : "Use disk version"}
      </button>
      {change.disk !== null && (
        <button
          type="button"
          disabled={disabled}
          className="rounded bg-primary px-2 py-1 text-primary-foreground"
          onClick={() => void onSettle(getReviewedContent() ?? content)}
        >
          Save reviewed version
        </button>
      )}
      {error && (
        <span role="alert" className="w-full text-destructive text-xs">
          {error}
        </span>
      )}
    </div>
  );
}
