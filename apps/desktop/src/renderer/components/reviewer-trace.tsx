import { ChevronRightIcon, CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogSectionTitle } from "@/components/ui/dialog-actions";
import { DialogList } from "@/components/ui/dialog-list";
import { Hint } from "@/components/ui/tooltip";
import { WorkspacePanelHeader } from "@/components/workspace/workspace-panel";
import type { ReactNode } from "react";
import type { TraceDisclosure } from "@/lib/reviewer-workflow";

const surface =
  "min-w-0 rounded-lg bg-background p-2 inset-ring-1 inset-ring-border/70";
const estimate = "Estimated share from recorded wording acceptances";
const measures =
  "Reviewer wrote first|Consultations|Wording accepted|Share of final text".split(
    "|",
  );
const columns = ["Section", "First draft", ...measures.slice(1)];
// biome-ignore format: Keep the small disclosure sections and their shared styles together.
export function ReviewerTrace({ trace, exportButton }: { trace: TraceDisclosure; exportButton: ReactNode }) {
  const disclosure = "flex cursor-pointer items-center gap-1 [&::-webkit-details-marker]:hidden";
  const chevron = <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/disclosure:rotate-90 motion-reduce:transition-none" />;
  const copy = () => navigator.clipboard.writeText(trace.statement).then(
    () => toast.success("Statement copied"), () => toast.error("Could not copy statement"),
  );
  return (
    <>
      <WorkspacePanelHeader className="@container" trailingContent={
        <Hint content="Copy statement"><Button size="icon-sm" variant="ghost" aria-label="Copy statement" onClick={copy}><CopyIcon /></Button></Hint>
      }>{exportButton}</WorkspacePanelHeader>
      <article aria-label="Trace disclosure" className="app-scrollbar @container wrap-anywhere min-h-0 flex-1 space-y-4 overflow-y-auto p-3 text-sm">
        <section className="space-y-2">
          <DialogSectionTitle as="h2">Statement</DialogSectionTitle>
          <p className={surface}>{trace.statement}</p>
          {trace.earlier && <p className="text-muted-foreground text-xs">{trace.earlier}</p>}
        </section>
        <section className="space-y-2">
          <DialogSectionTitle as="h2">At a glance</DialogSectionTitle>
          <dl className="grid @min-[34rem]:grid-cols-4 grid-cols-2 gap-2">
            {measures.map((label, index) => <div key={label} className={surface}>
              <dt className="text-muted-foreground text-xs">{label}</dt><dd className="font-semibold tabular-nums">{trace.overview[index]}</dd>
            </div>)}
          </dl>
        </section>
        <section className="space-y-2">
          <DialogSectionTitle as="h2">By section</DialogSectionTitle>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keep the horizontal scroll region keyboard-accessible. */}
          <div role="region" aria-label="Section table" tabIndex={0} className="app-scrollbar overflow-x-auto">
            <table className="w-full min-w-100 whitespace-nowrap text-left text-xs tabular-nums [&_td]:px-1">
              <thead><tr>{columns.map((label) => <th key={label} scope="col" className="p-1 font-medium text-muted-foreground">{label === measures[3] ? <Hint content={estimate}><button type="button" className="text-left underline decoration-dotted">{label}</button></Hint> : label}</th>)}</tr></thead>
              <tbody className="divide-y divide-border/60">{trace.stages.map((row) => <tr key={row.label}>
                <th scope="row" className="p-1 font-medium">{row.label}</th><td>{row.first}</td><td>{row.consultations}</td><td>{row.wording}</td>
                <td><span className="flex items-center gap-2">
                  {row.share === null ? "—" : <><span className="h-2 w-12 overflow-hidden rounded-full bg-foreground/10"><span className="block h-full rounded-full bg-foreground/15" style={{ width: `${row.share}%` }} /></span>{row.share}%</>}
                </span></td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
        <section className="space-y-2">
          <DialogSectionTitle as="h2">What the assistant was asked</DialogSectionTitle>
          <DialogList className="[&>li]:justify-between [&>li]:p-1">
            {trace.requests.map(([label, count]) => <li key={label}><span>{label}</span><span className="tabular-nums">{count}</span></li>)}
          </DialogList>
        </section>
        {([true, false] as const).map((accepted) => {
          const changes = accepted ? trace.accepted : trace.declined;
          return <section key={String(accepted)} className="space-y-2">
            <DialogSectionTitle as="h2">{accepted ? "Wording taken from the assistant" : "Suggestions the reviewer declined"}</DialogSectionTitle>
            {changes.length === 0 && <p className="text-muted-foreground">None recorded.</p>}
            {changes.map(({ label, before, after }) => <details key={label} className="group/disclosure rounded-lg border px-2 py-1">
              <summary className={disclosure}>{chevron}{label}</summary>
              <div className="grid @min-[30rem]:grid-cols-2 gap-2 py-2">
                <blockquote className={surface}><div className="text-muted-foreground text-xs">{accepted ? "Reviewer's wording" : "Assistant's proposal"}</div><p className="whitespace-pre-wrap">{before || "No prior wording."}</p></blockquote>
                <blockquote className={surface}><div className="text-muted-foreground text-xs">{accepted ? "Accepted wording" : "Wording kept"}</div><p className="whitespace-pre-wrap">{after.some(([text]) => text) ? after.map(([text, marked], index) => marked ? <mark key={index} className="bg-accent font-medium text-accent-foreground">{text}</mark> : text) : "No wording kept."}</p></blockquote>
              </div>
            </details>)}
          </section>;
        })}
        <section className="space-y-2"><DialogSectionTitle as="h2">Scores</DialogSectionTitle><p>{trace.scores}</p></section>
        <details className="group/disclosure rounded-lg border px-2 py-1">
          <summary className={`${disclosure} font-semibold`}>{chevron}Full record <span className="font-normal text-muted-foreground text-xs">({trace.record.length})</span></summary>
          {trace.record.length === 0 ? <p className="py-2 text-muted-foreground">No exchanges recorded.</p> : trace.record.map(([heading, ...parts], index) => <div key={index} className="space-y-1 border-t py-2">
            <p className="font-medium">{heading}</p>{parts.map((text, index) => <blockquote key={index} className="whitespace-pre-wrap border-l pl-2">{text}</blockquote>)}
          </div>)}
        </details>
      </article>
    </>
  );
}
