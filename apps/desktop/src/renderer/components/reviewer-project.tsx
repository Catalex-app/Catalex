import { useEffect, useState } from "react";
import { invoke } from "@/lib/desktop/core";
import { getCurrentWindow } from "@/lib/desktop/window";
import { openPdfSource, type PdfSource } from "@/lib/mupdf/pdf-source";
import {
  selectReviewMainPdf,
  type ReviewerProject,
} from "@/lib/reviewer-project";
import { useDocumentStore } from "@/stores/document-store";
import { PdfPreview } from "@/components/workspace/preview/pdf-preview";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface ReviewerContext {
  projectRoot: string;
  project: ReviewerProject;
}

/** Project opening only. Guided review composition is a subsequent slice. */
export function ReviewerProjectScreen() {
  const [context, setContext] = useState<ReviewerContext | null>(null);
  const [selection, setSelection] = useState("");
  const [viewing, setViewing] = useState("");
  const [pdf, setPdf] = useState<PdfSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const files = useDocumentStore((state) => state.files);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void (async () => {
      const next = await invoke<ReviewerContext>("desktop:reviewer:context");
      if (cancelled) return;
      if (useDocumentStore.getState().projectRoot !== next.projectRoot)
        await useDocumentStore.getState().openProject(next.projectRoot);
      if (cancelled) return;
      setContext(next);
      setViewing(next.project.review.mainPdf ?? "");
      document.documentElement.dataset.uiTheme = "modern";
    })().catch((error) => {
      if (!cancelled) setError(String(error));
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  useEffect(() => {
    let cancelled = false;
    setPdf(null);
    if (context && viewing) {
      setError(null);
      void openPdfSource(`${context.projectRoot}/${viewing}`)
        .then((source) => {
          if (!cancelled) setPdf(source);
        })
        .catch((error) => {
          if (!cancelled)
            setError(`Could not open ${viewing}: ${String(error)}`);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [context?.projectRoot, viewing, attempt]);

  const pdfs = files.filter((file) => file.type === "pdf");
  const choices = (
    value: string,
    onValueChange: (value: string) => void,
    label: string,
  ) => (
    <Select value={value} onValueChange={onValueChange} disabled={busy}>
      <SelectTrigger aria-label={label} className="w-64">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {pdfs.map((file) => (
          <SelectItem key={file.id} value={file.relativePath}>
            {file.relativePath}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <main
      className="flex h-full flex-col bg-background"
      data-testid="reviewer-project"
    >
      <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4 pl-20">
        <span className="min-w-0 flex-1 truncate font-medium text-sm">
          {context?.projectRoot.split(/[/\\]/).pop() ?? "Opening project…"}{" "}
          <span className="ml-2 font-normal text-muted-foreground">
            Reviewer
          </span>
        </span>
        {context?.project.review.mainPdf &&
          choices(viewing, setViewing, "View PDF")}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void getCurrentWindow().close()}
        >
          Close project
        </Button>
      </header>
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b p-3 text-destructive text-sm"
        >
          <span>{error}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Retry
          </Button>
        </div>
      )}
      {!context ? (
        <div className="m-auto text-muted-foreground text-sm">
          Opening reviewer project…
        </div>
      ) : !context.project.review.mainPdf ? (
        <section className="m-auto flex max-w-sm flex-col items-start gap-4 p-6">
          <h1 className="font-medium">Choose the main paper</h1>
          <p className="text-muted-foreground text-sm">
            Other files remain supporting material.
          </p>
          {pdfs.length ? (
            choices(selection, setSelection, "Main PDF")
          ) : (
            <p className="text-muted-foreground text-sm">
              No PDF files in this project.
            </p>
          )}
          <Button
            disabled={!selection || busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const review = await selectReviewMainPdf(
                  context.projectRoot,
                  context.project.review,
                  selection,
                );
                setContext({
                  ...context,
                  project: { ...context.project, review },
                });
                setViewing(review.mainPdf ?? "");
              } catch (error) {
                setError(String(error));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Opening…" : "Open paper"}
          </Button>
        </section>
      ) : (
        <div className="min-h-0 flex-1">
          {pdf ? (
            <PdfPreview
              standalonePdfData={pdf}
              standaloneRootFileId={viewing}
              isolatedSnapshot
            />
          ) : (
            !error && (
              <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
                Opening PDF…
              </div>
            )
          )}
        </div>
      )}
    </main>
  );
}
