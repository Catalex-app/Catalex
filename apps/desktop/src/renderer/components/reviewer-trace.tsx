import { ChevronRightIcon, CopyIcon } from "lucide-react";
import { ChevronsDownUpIcon, ChevronsUpDownIcon } from "lucide-react";
import { Collapsible } from "radix-ui";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogSectionTitle } from "@/components/ui/dialog-actions";
import { Hint } from "@/components/ui/tooltip";
import { WorkspacePanelHeader } from "@/components/workspace/workspace-panel";
import { type ReactNode, useId, useState } from "react";
import { MARKDOWN_READING_WIDTH } from "@/lib/markdown-theme";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";
import { reviewerNoteClass } from "./reviewer-note-style";

const estimate =
  "Counts words added by accepted suggestions that are still in the text. Paraphrases and text typed by hand are not counted.";
const assistant = "bg-violet-600 not-print:dark:bg-violet-400";
const assistantTint =
  "bg-violet-500/15 text-violet-600 not-print:dark:text-violet-400";
const neutral = "bg-foreground/15";

// biome-ignore format: Keep the small disclosure sections and their shared styles together.
export function ReviewerTrace({ trace, headerCommands, printing = false }: { trace: TraceDisclosure; headerCommands: ReactNode; printing?: boolean }) {
  const chevron = <ChevronRightIcon data-review-print-hide aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/disclosure:rotate-90 motion-reduce:transition-none" />;
  const copy = () => navigator.clipboard.writeText(trace.statement).then(
    () => toast.success("Statement copied"), () => toast.error("Could not copy statement"),
  );
  const id = useId();
  const percentage = Number.parseInt(trace.overview[3], 10) || 0;
  const sectionSizes = trace.stages.map(({ word_count }) => Number.parseInt(word_count.split(" of ")[1], 10));
  const longestSection = Math.max(0, ...sectionSizes);
  const [openSections, setOpenSections] = useState<string[]>([]);
  const [recordOpen, setRecordOpen] = useState(false);
  const allOpen = trace.stages.every(({ label }) => openSections.includes(label));
  const toggleAllLabel = allOpen ? "Collapse all" : "Expand all";
  return (
    <>
      <WorkspacePanelHeader className="@container">{headerCommands}</WorkspacePanelHeader>
      <article data-review-print-content="trace" aria-label="Trace disclosure" className="app-scrollbar @container wrap-anywhere min-h-0 flex-1 overflow-y-auto p-3 text-sm">
        <div className="mx-auto space-y-6" style={{ maxWidth: MARKDOWN_READING_WIDTH }}>
          <div className="space-y-2">
            <div className="flex items-end gap-3 pb-1">
              <Hint content={estimate}><button type="button" className="shrink-0 cursor-help font-semibold text-5xl tabular-nums tracking-tight decoration-dotted hover:underline">{trace.overview[3]}</button></Hint>
              <div className="pb-0.5"><p className="font-medium">from accepted suggestions</p><p className="text-muted-foreground text-xs">{trace.word_count} still in the review</p></div>
            </div>
            <div role="img" aria-label={trace.overview[3] === "—" ? "No current review text" : `${percentage} of 100 squares from accepted suggestions`}
              className="grid @min-[44rem]:grid-cols-[repeat(100,minmax(0,1fr))] grid-cols-[repeat(50,minmax(0,1fr))] @min-[24rem]:gap-0.5 gap-px">
              {Array.from({ length: 100 }, (_, i) => <span key={i} data-credited={i < percentage} className={`aspect-square rounded-xs ${i < percentage ? assistant : neutral}`} />)}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
              {[["Reviewer", neutral], ["From the assistant", assistant]].map(([label, color]) => <span key={label} className="flex items-center gap-1.5"><span aria-hidden="true" className={`size-2 rounded-xs ${color}`} />{label}</span>)}
            </div>
          </div>
          <dl className="grid @min-[20rem]:grid-cols-3 grid-cols-2 gap-y-2">
            {["Sections drafted by the reviewer", "Consultations", "Suggestions accepted"].map((label, index) => <div key={label} className="flex min-w-0 flex-col border-border border-l px-3 first:border-l-0 first:pl-0 @max-[20rem]:last:col-span-full @max-[20rem]:last:border-t @max-[20rem]:last:border-l-0 @max-[20rem]:last:pt-2 @max-[20rem]:last:pl-0">
              <dt className="text-muted-foreground text-xs">{label}</dt><dd className="-order-1 font-semibold text-lg tabular-nums">{trace.overview[index]}</dd>
              {index === 1 && trace.models.length > 0 && <dd className="text-muted-foreground text-xs">{trace.models.join(", ")}</dd>}
            </div>)}
          </dl>
          <section aria-label="Statement" className="space-y-2">
            <div className="flex items-center gap-1">
              <DialogSectionTitle as="h2">Statement</DialogSectionTitle>
              <Hint content="Copy statement"><Button data-review-print-hide type="button" size="icon-xs" variant="ghost" aria-label="Copy statement" className="text-muted-foreground" onClick={copy}><CopyIcon aria-hidden="true" /></Button></Hint>
            </div>
            <div className={`${reviewerNoteClass} select-text bg-muted`}>{trace.statement}</div>
          </section>
          <section aria-label="By section" className="space-y-2">
            <div className="flex items-center gap-1">
              <DialogSectionTitle as="h2">By section</DialogSectionTitle>
              <Hint content={toggleAllLabel}><Button data-review-print-hide type="button" size="icon-xs" variant="ghost" aria-label={toggleAllLabel} className="text-muted-foreground"
                onClick={() => setOpenSections(allOpen ? [] : trace.stages.map(({ label }) => label))}>
                {allOpen ? <ChevronsDownUpIcon aria-hidden="true" /> : <ChevronsUpDownIcon aria-hidden="true" />}
              </Button></Hint>
            </div>
            <ul className="grid @min-[24rem]:grid-cols-[auto_minmax(0,1fr)_auto_0.875rem] grid-cols-[minmax(0,1fr)_auto_0.875rem] divide-y divide-border border-border border-y">
              <li aria-label={trace.free_discussion} className="col-span-full grid grid-cols-subgrid items-center gap-x-2 gap-y-1 px-1 py-2.5">
                <span className="@min-[24rem]:col-span-1 col-span-2 whitespace-nowrap font-medium">Free Discussion</span>
                <span className="col-span-2 @min-[24rem]:col-start-2 col-start-1 whitespace-nowrap @min-[24rem]:text-right text-muted-foreground tabular-nums">{trace.free_discussion.replace(/^Free Discussion: /, "")}</span>
              </li>
              {trace.stages.map(({ label, first, chats, consultations, models, word_count, pending, accepted, declined }, index) => {
                const [retained, wordTotal] = word_count.split(" of ");
                const words = sectionSizes[index];
                const share = words ? (100 * Number(retained)) / words : 0;
                const count = words ? <><strong className="font-semibold text-foreground">{retained}</strong> of {wordTotal}</> : "0 words";
                const row = `${id}-${index}`;
                return <Collapsible.Root asChild key={label} open={printing || openSections.includes(label)}
                  onOpenChange={(open) => setOpenSections((sections) => open ? [...sections, label] : sections.filter((section) => section !== label))}><li className="col-span-full grid grid-cols-subgrid">
                  <Collapsible.Trigger aria-labelledby={`${row}-label ${row}-chats`} aria-describedby={`${row}-words`} className="group/disclosure col-span-full grid w-full cursor-pointer grid-cols-subgrid items-center gap-x-2 gap-y-1 rounded-sm px-1 py-2.5 text-left">
                    <span id={`${row}-label`} className="@min-[24rem]:col-span-1 col-span-2 col-start-1 row-start-1 whitespace-nowrap font-medium">{label}</span>
                    <span className="@min-[24rem]:col-start-2 col-start-1 @min-[24rem]:row-start-1 row-start-2 flex min-w-0 items-center gap-1.5 whitespace-nowrap tabular-nums"><span id={`${row}-words`} role="img" aria-label={`${word_count} from accepted suggestions`}
                      className={words ? `h-1.5 shrink-0 rounded-full ${neutral}` : "sr-only"}
                      style={words ? { width: `${(100 * words) / longestSection}%` } : undefined}>
                      {share > 0 && <span className={`block h-full min-w-[3px] rounded-full ${assistant}`} style={{ width: `${share}%` }} />}
                    </span><span aria-hidden="true" className="text-muted-foreground">{count}</span></span>
                    <span aria-hidden="true" className="invisible @min-[24rem]:col-start-3 col-start-2 @min-[24rem]:row-start-1 row-start-2 whitespace-nowrap tabular-nums">{count}</span>
                    <span id={`${row}-chats`} className="sr-only">{chats} {chats === 1 ? "chat" : "chats"} · {consultations} {consultations === 1 ? "exchange" : "exchanges"}</span>
                    <span className="@min-[24rem]:col-start-4 col-start-3 row-start-1">{chevron}</span>
                  </Collapsible.Trigger>
                  <Collapsible.Content className="col-span-full space-y-2 pb-3">
                    <div className="space-y-1 px-1 text-muted-foreground">
                      <p>First draft: {first}</p>
                      <p aria-hidden="true">{chats} {chats === 1 ? "chat" : "chats"} · {consultations} {consultations === 1 ? "exchange" : "exchanges"}</p>
                      {models.length > 0 && <p>{models.join(", ")}</p>}
                    </div>
                    {(accepted.length > 0 || declined.length > 0) && <div className="flex flex-wrap gap-1">
                      {accepted.some(({ rewritten }) => !rewritten) && <Badge variant="secondary" className={assistantTint}>Suggest wording · accepted</Badge>}
                      {accepted.some(({ rewritten }) => rewritten) && <Badge variant="secondary">Suggest wording · accepted, later rewritten</Badge>}
                      {declined.length > 0 && <Badge variant="secondary">Suggest wording · declined</Badge>}
                    </div>}
                    {[...accepted, ...declined].map(({ before, after, rewritten, from_free_discussion }, index) => {
                      const kept = after.some(([text]) => text) ? after : [["No wording kept.", false] as const];
                      const prior = [[before || "No prior wording.", false] as const];
                      const pair = index < accepted.length
                        ? [["Reviewer's wording", prior], [rewritten ? "Accepted wording no longer in the text" : "Accepted wording", kept]] as const
                        : [["Reviewer kept", kept], ["Assistant offered", prior]] as const;
                      return <div key={index} data-trace-pair className="grid @min-[30rem]:grid-cols-2 @min-[30rem]:divide-x divide-y @min-[30rem]:divide-y-0 divide-border rounded-lg border border-border bg-muted/40">
                        {pair.map(([title, parts], side) => <blockquote key={title} className="min-w-0 p-2"><div className="text-muted-foreground text-xs">{title}{side === 1 && from_free_discussion ? " · Free Discussion" : ""}</div><p className="whitespace-pre-wrap">{parts.map(([text, marked], i) => marked ? <mark key={i} className={`${assistantTint} rounded-xs font-medium`}>{text}</mark> : text)}</p></blockquote>)}
                      </div>;
                    })}
                    {pending && <div className="space-y-1 px-1"><Badge variant="secondary">Suggest wording · pending</Badge><p className="text-muted-foreground">No decision recorded.</p></div>}
                  </Collapsible.Content>
                </li></Collapsible.Root>;
              })}
            </ul>
          </section>
          <section className="space-y-2"><DialogSectionTitle as="h2">Scores</DialogSectionTitle><p>{trace.scores}</p></section>
          <section aria-label="Full record" className="space-y-2">
            <DialogSectionTitle as="h2">Full record</DialogSectionTitle>
            <Collapsible.Root open={printing || recordOpen} onOpenChange={setRecordOpen} className={`${reviewerNoteClass} bg-muted`}>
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
