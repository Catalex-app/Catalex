import { ChevronRightIcon, CopyIcon } from "lucide-react";
import { ChevronsDownUpIcon, ChevronsUpDownIcon } from "lucide-react";
import { Collapsible } from "radix-ui";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogSectionTitle } from "@/components/ui/dialog-actions";
import { Hint } from "@/components/ui/tooltip";
import { WorkspacePanelHeader } from "@/components/workspace/workspace-panel";
import { type ReactNode, useState } from "react";
import { MARKDOWN_READING_WIDTH } from "@/lib/markdown-theme";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";
import { reviewerNoteClass } from "./reviewer-note-style";

// biome-ignore format: Keep the small disclosure sections and their shared styles together.
export function ReviewerTrace({ trace, exportButton }: { trace: TraceDisclosure; exportButton: ReactNode }) {
  const chevron = <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/disclosure:rotate-90 motion-reduce:transition-none" />;
  const copy = () => navigator.clipboard.writeText(trace.statement).then(
    () => toast.success("Statement copied"), () => toast.error("Could not copy statement"),
  );
  const [openSections, setOpenSections] = useState<string[]>([]);
  const allOpen = trace.stages.every(({ label }) => openSections.includes(label));
  const toggleAllLabel = allOpen ? "Collapse all" : "Expand all";
  return (
    <>
      <WorkspacePanelHeader className="@container">{exportButton}</WorkspacePanelHeader>
      <article aria-label="Trace disclosure" className="app-scrollbar @container wrap-anywhere min-h-0 flex-1 overflow-y-auto p-3 text-sm">
        <div className="mx-auto space-y-6" style={{ maxWidth: MARKDOWN_READING_WIDTH }}>
          <dl className="grid grid-cols-2 gap-y-2">
            {["Sections drafted by the reviewer", "Consultations"].map((label, index) => <div key={label} className="flex min-w-0 flex-col border-border border-l px-3 first:border-l-0 first:pl-0">
              <dt className="text-muted-foreground text-xs">{label}</dt><dd className="-order-1 font-semibold text-lg tabular-nums">{trace.overview[index]}</dd>
              {index === 1 && trace.models.length > 0 && <dd className="text-muted-foreground text-xs">{trace.models.join(", ")}</dd>}
            </div>)}
          </dl>
          <p className="text-muted-foreground text-xs">{trace.free_discussion}</p>
          <section aria-label="Statement" className="space-y-2">
            <div className="flex items-center gap-1">
              <DialogSectionTitle as="h2">Statement</DialogSectionTitle>
              <Hint content="Copy statement"><Button type="button" size="icon-xs" variant="ghost" aria-label="Copy statement" className="text-muted-foreground" onClick={copy}><CopyIcon aria-hidden="true" /></Button></Hint>
            </div>
            <div className={`${reviewerNoteClass} select-text bg-muted`}>{trace.statement}</div>
          </section>
          <section aria-label="By section" className="space-y-2">
            <div className="flex items-center gap-1">
              <DialogSectionTitle as="h2">By section</DialogSectionTitle>
              <Hint content={toggleAllLabel}><Button type="button" size="icon-xs" variant="ghost" aria-label={toggleAllLabel} className="text-muted-foreground"
                onClick={() => setOpenSections(allOpen ? [] : trace.stages.map(({ label }) => label))}>
                {allOpen ? <ChevronsDownUpIcon aria-hidden="true" /> : <ChevronsUpDownIcon aria-hidden="true" />}
              </Button></Hint>
            </div>
            <ul className="divide-y divide-border border-border border-y">
              {trace.stages.map(({ label, first, chats, consultations, models }) => (
                <Collapsible.Root asChild key={label} open={openSections.includes(label)}
                  onOpenChange={(open) => setOpenSections((sections) => open ? [...sections, label] : sections.filter((section) => section !== label))}>
                  <li>
                    <Collapsible.Trigger className="group/disclosure flex w-full cursor-pointer items-center gap-2 rounded-sm px-1 py-2.5 text-left">
                      <span className="flex-1 font-medium">{label}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {chats} {chats === 1 ? "chat" : "chats"} · {consultations} {consultations === 1 ? "exchange" : "exchanges"}
                      </span>
                      {chevron}
                    </Collapsible.Trigger>
                    <Collapsible.Content className="space-y-1 px-1 pb-3 text-muted-foreground">
                      <p>First draft: {first}</p>
                      {models.length > 0 && <p>{models.join(", ")}</p>}
                    </Collapsible.Content>
                  </li>
                </Collapsible.Root>
              ))}
            </ul>
          </section>
          <section className="space-y-2"><DialogSectionTitle as="h2">Scores</DialogSectionTitle><p>{trace.scores}</p></section>
          <section aria-label="Full record" className="space-y-2">
            <DialogSectionTitle as="h2">Full record</DialogSectionTitle>
            <Collapsible.Root className={`${reviewerNoteClass} bg-muted`}>
              {trace.record.length ? <>
                <Collapsible.Trigger className="group/disclosure -mx-2.5 -my-2 flex w-[calc(100%+1.25rem)] cursor-pointer items-center gap-1.5 rounded-panel px-2.5 py-2 font-medium">
                  {chevron}{trace.record.length} {trace.record.length === 1 ? "exchange" : "exchanges"}
                </Collapsible.Trigger>
                <Collapsible.Content className="pt-2">
                  {trace.record.map(([heading, ...parts], index) => <div key={index} className="space-y-1 border-border border-t py-2">
                    <p className="font-medium">{heading}</p>{parts.map((text, index) => <blockquote key={index} className="whitespace-pre-wrap border-l pl-2">{text}</blockquote>)}
                  </div>)}
                </Collapsible.Content>
              </> : <p className="text-muted-foreground">No exchanges recorded</p>}
            </Collapsible.Root>
          </section>
        </div>
      </article>
    </>
  );
}
