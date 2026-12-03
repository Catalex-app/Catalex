import { ChevronRightIcon, CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogSectionTitle } from "@/components/ui/dialog-actions";
import { Hint } from "@/components/ui/tooltip";
import { WorkspacePanelHeader } from "@/components/workspace/workspace-panel";
import type { ReactNode } from "react";
import { MARKDOWN_READING_WIDTH } from "@/lib/markdown-theme";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";

const surface =
  "min-w-0 rounded-lg bg-background p-2 inset-ring-1 inset-ring-border/70";
const estimate =
  "Estimated share from recorded wording acceptances. Positions of repeated words are estimated.";
const assistant = "bg-blue-500";
const assistantTint = "bg-blue-500/15 text-foreground";
const neutral = "bg-foreground/15";
// biome-ignore format: Keep swatches and their labels together.
const legend = (reviewer: string, fromAssistant: string) => <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
  {[reviewer, fromAssistant].map((label, i) => <span key={label} className="flex items-center gap-1.5"><span aria-hidden="true" className={`size-2 rounded-xs ${i ? assistant : neutral}`} />{label}</span>)}
</div>;
// biome-ignore format: Keep the small disclosure sections and their shared styles together.
export function ReviewerTrace({ trace, exportButton }: { trace: TraceDisclosure; exportButton: ReactNode }) {
  const disclosure = "flex cursor-pointer items-center gap-1 [&::-webkit-details-marker]:hidden";
  const chevron = <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/disclosure:rotate-90 motion-reduce:transition-none" />;
  const copy = () => navigator.clipboard.writeText(trace.statement).then(
    () => toast.success("Statement copied"), () => toast.error("Could not copy statement"),
  );
  const percentage = Number.parseInt(trace.overview[3], 10) || 0;
  return (
    <>
      <WorkspacePanelHeader className="@container" trailingContent={
        <Hint content="Copy statement"><Button size="icon-sm" variant="ghost" aria-label="Copy statement" onClick={copy}><CopyIcon /></Button></Hint>
      }>{exportButton}</WorkspacePanelHeader>
      <article aria-label="Trace disclosure" className="app-scrollbar @container wrap-anywhere min-h-0 flex-1 overflow-y-auto p-3 text-sm">
        <div className="mx-auto space-y-3" style={{ maxWidth: MARKDOWN_READING_WIDTH }}>
          <div className={`${surface} space-y-2`}>
            <div className="flex items-center gap-2">
              <Hint content={estimate}><button type="button" className="cursor-help font-semibold text-3xl tabular-nums tracking-tight decoration-dotted hover:underline">{trace.overview[3]}</button></Hint>
              <div><p className="font-medium">from accepted suggestions</p><p className="text-muted-foreground text-xs">of the current review text</p></div>
            </div>
            <div role="img" aria-label={trace.overview[3] === "—" ? "No current review text" : `${percentage} of 100 squares from accepted suggestions`}
              className="grid @min-[44rem]:grid-cols-[repeat(100,minmax(0,1fr))] grid-cols-[repeat(50,minmax(0,1fr))] @min-[24rem]:gap-0.5 gap-px">
              {Array.from({ length: 100 }, (_, i) => <span key={i} data-credited={i < percentage} className={`aspect-square rounded-xs ${i < percentage ? assistant : neutral}`} />)}
            </div>
            {legend("Reviewer", "From the assistant")}
          </div>
          <dl className="grid @min-[20rem]:grid-cols-3 grid-cols-2 gap-2 @max-[20rem]:[&>div:last-child]:col-span-full">
            {["Sections drafted by the reviewer", "Consultations", "Suggestions accepted"].map((label, index) => <div key={label} className={`${surface} flex flex-col`}>
              <dt className="text-muted-foreground text-xs">{label}</dt><dd className="-order-1 font-semibold text-base tabular-nums">{trace.overview[index]}</dd>
              {index === 1 && trace.models.length > 0 && <dd className="text-muted-foreground text-xs">{trace.models.join(", ")}</dd>}
            </div>)}
          </dl>
          <section aria-label="Statement" className={`${surface} select-text space-y-1`}><p>{trace.statement}</p>{trace.earlier && <p className="text-muted-foreground text-xs">{trace.earlier}</p>}</section>
          <div className="space-y-2">
            {trace.stages.map(({ label, share, sentences, requests, accepted, declined, consultations }) => (
              <details key={label} data-trace-section className={`${surface} group/disclosure`}>
                <summary className="block cursor-pointer space-y-2 [&::-webkit-details-marker]:hidden">
                  <span className="flex items-center gap-2 font-medium">
                    <span className="flex-1">{label}</span><span className="tabular-nums">{share === null ? "—" : `${share}%`}</span>{chevron}
                  </span>
                  {sentences.length > 0 && <span role="img" aria-label={`${sentences.filter(([, marked]) => marked).length} of ${sentences.length} sentences with wording from the assistant`} className="flex flex-wrap gap-0.5">
                    {sentences.map(([length, marked], index) => <span key={index} data-credited={marked} className={`h-2 max-w-full rounded-full ${marked ? assistant : neutral}`} style={{ width: `${length * 2}px` }} />)}
                  </span>}
                  {consultations === 0 ? <span className="block text-muted-foreground text-xs">No assistant use</span> : <span className="flex flex-wrap gap-1">
                    {requests.filter(([kind, count]) => count > (kind === "Suggest wording" ? accepted.length + declined.length : 0)).map(([kind]) => <Badge key={kind} variant="secondary">{kind}</Badge>)}
                    {accepted.length > 0 && <Badge variant="secondary" className={assistantTint}>Suggest wording · accepted</Badge>}
                    {declined.length > 0 && <Badge variant="secondary">Suggest wording · declined</Badge>}
                  </span>}
                </summary>
                {accepted.length + declined.length === 0 && <p className="pt-2 text-muted-foreground text-xs">No wording decisions recorded.</p>}
                {[...accepted, ...declined].map(({ before, after }, index) => {
                  const kept = after.some(([text]) => text) ? after : [["No wording kept.", false] as const];
                  const prior = [[before || "No prior wording.", false] as const];
                  const pair = index < accepted.length
                    ? [["Reviewer's wording", prior], ["Accepted wording", kept]] as const
                    : [["Reviewer kept", kept], ["Assistant offered", prior]] as const;
                  return <div key={index} className="grid @min-[30rem]:grid-cols-2 gap-2 pt-2">
                    {pair.map(([title, parts]) => <blockquote key={title} className={`${surface} bg-muted/40`}><div className="text-muted-foreground text-xs">{title}</div><p className="whitespace-pre-wrap">{parts.map(([text, marked], i) => marked ? <mark key={i} className={`${assistantTint} rounded-xs font-medium`}>{text}</mark> : text)}</p></blockquote>)}
                  </div>;
                })}
              </details>
            ))}
            {legend("Reviewer's sentence", "Sentence with wording from the assistant")}
          </div>
        <section className="space-y-2"><DialogSectionTitle as="h2">Scores</DialogSectionTitle><p>{trace.scores}</p></section>
        <details className="group/disclosure rounded-lg border px-2 py-1">
          <summary className={`${disclosure} font-semibold`}>{chevron}Full record <span className="font-normal text-muted-foreground text-xs">({trace.record.length})</span></summary>
          {trace.record.length === 0 ? <p className="py-2 text-muted-foreground">No exchanges recorded.</p> : trace.record.map(([heading, ...parts], index) => <div key={index} className="space-y-1 border-t py-2">
            <p className="font-medium">{heading}</p>{parts.map((text, index) => <blockquote key={index} className="whitespace-pre-wrap border-l pl-2">{text}</blockquote>)}
          </div>)}
        </details>
        </div>
      </article>
    </>
  );
}
