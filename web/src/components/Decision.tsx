import { ChevronDown } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { label, number } from "@/lib/labels";
import type { ActionResultView, DecisionResult, SimulationResult } from "../../../src/result";

type Policy = ActionResultView["policies"][number];
const triggerClass = "group flex w-full items-center justify-between gap-3 py-2.5 text-left text-sm";
const Chevron = () => <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />;

function Notice({ children, attention }: { children: React.ReactNode; attention?: boolean }) {
  return <Alert role="note" variant={attention ? "destructive" : "default"} className="mt-3"><AlertDescription>{children}</AlertDescription></Alert>;
}

function status(policy: Policy): string {
  if (policy.error || policy.requirements.some(item => item.state === "error")) return "Could not evaluate";
  if (policy.prohibitions.some(item => item.state === "true")) return "Prohibited";
  if (policy.applies === "unknown") return "Applicability unknown";
  if (policy.requirements.some(item => item.state === "missing")) return "Required";
  if (policy.requirements.some(item => item.state === "unknown")) return "Needs information";
  if (policy.requirements.some(item => item.state === "waived")) return "Exception applied";
  if (policy.kind === "advisory") return "Recommendation";
  if (policy.kind === "exception") return policy.exception === "in_force" ? "Exception in force" : "Exception not verified";
  return policy.requirements.length ? "Met" : "Applies";
}

// What a fact rests on: the person's own words, or something Recon checked itself.
function source(item: Policy["consulted"][number]) {
  if (item.source === "trusted") return typeof item.value === "boolean" ? (item.value ? "Verified by Recon" : "No verified record") : "Recon's own data";
  if (item.value === "unknown") return "Not stated";
  return item.quote ? `Stated in the request: “${item.quote}”${item.grounded === false ? " (quote not found)" : ""}` : "Given by the simulation";
}

// `said` holds statements already shown under "Why", so the row does not repeat them.
const plainStatement = (text: string) => text.replace(/^(Mandatory|Advisory|Explicit exception|Priority)\.\s*/, "");

function PolicyRow({ policy, said }: { policy: Policy; said: string[] }) {
  return <li className="border-b">
    <Collapsible>
      <CollapsibleTrigger className={triggerClass}>
        <code className="text-xs text-primary">{policy.id}</code>
        <span className="ml-auto flex items-center gap-2"><Badge variant="secondary">{status(policy)}</Badge><Chevron /></span>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-2 pb-2.5 text-sm">
        {!said.includes(plainStatement(policy.statement)) && <p>{policy.statement}</p>}
        {policy.requirements.length > 0 && <ul className="list-disc ps-5">{policy.requirements.map(item => <li key={item.id}>
          {item.label}: {label(item.state === "verified" ? "satisfied" : item.state)}{item.claimedOnly && " (claimed, not verified)"}{item.waivedBy && ` by ${item.waivedBy}`}
        </li>)}</ul>}
        {policy.obligations.length > 0 && <ul className="list-disc ps-5">{policy.obligations.map(item => <li key={item}>{item}</li>)}</ul>}
        {policy.consulted.length > 0 && <dl className="grid gap-1 text-xs text-muted-foreground">
          {policy.consulted.map(item => <div key={item.fact} className="flex flex-wrap gap-x-2">
            <dt><code>{item.fact}</code> = {Array.isArray(item.value) ? item.value.join(", ") : String(item.value)}</dt><dd>{source(item)}</dd>
          </div>)}
        </dl>}
        <small className="text-xs text-muted-foreground">{policy.path}</small>
      </CollapsibleContent>
    </Collapsible>
  </li>;
}

function PlainRow({ id, text, statement, path }: { id: string; text: string; statement: string; path: string }) {
  return <li className="border-b">
    <Collapsible>
      <CollapsibleTrigger className={triggerClass}>
        <code className="text-xs text-primary">{id}</code>
        <span className="ml-auto flex items-center gap-2"><Badge variant="secondary">{text}</Badge><Chevron /></span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-2.5 text-sm"><p>{statement}</p><small className="text-xs text-muted-foreground">{path}</small></CollapsibleContent>
    </Collapsible>
  </li>;
}

const severe = ["restricted_action", "evaluation_error", "policy_conflict"];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="mt-3"><h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>{children}</div>;
}
const List = ({ items }: { items: string[] }) => <ul className="list-disc space-y-1 ps-5 text-sm">{items.map(item => <li key={item}>{item}</li>)}</ul>;

function ActionDetail({ action, many }: { action: ActionResultView; many: boolean }) {
  // Recommendations are listed once, under their own heading, not as policies as well.
  const shown = action.policies.filter(policy => policy.applies !== "false" && policy.kind !== "advisory");
  const topics = action.topicPolicies ?? [];
  const evidence = shown.length + action.guidance.length + topics.length;
  return <div className={many ? "border-t py-3" : ""}>
    {many && <div className="flex items-start justify-between gap-3">
      <strong className="text-sm">{action.label}</strong>
      <Badge variant={severe.includes(action.decision) ? "destructive" : "secondary"} className="shrink-0">{label(action.decision)}</Badge>
    </div>}
    {many && <p className="mt-1 text-sm">{action.answer}</p>}
    {action.mode === "hypothetical" && <Notice>Hypothetical: assessed as if the action were carried out.</Notice>}
    {action.steps.length > 0 && <Section title="Next steps"><List items={action.steps} /></Section>}
    {action.needs.length > 0 && <Section title="Recon needs to know"><List items={action.needs.map(need => need.ask)} /></Section>}
    {action.conflicts.map((conflict, index) => <Notice key={index} attention>{conflict.note}</Notice>)}
    {action.notes.filter(note => !note.startsWith("Hypothetical") && !note.startsWith("Cancelled")).map(note => <Notice key={note}>{note}</Notice>)}
    {action.coverageIncomplete && <Notice attention>Recon found no policy filed under this topic, so it cannot say nothing applies.</Notice>}
    {action.consider.length > 0 && <Section title="Worth thinking through"><List items={action.consider} /></Section>}
    {!many && action.why.length > 0 && <Section title="Why"><div className="grid gap-1.5 text-sm">{action.why.map(text => <p key={text}>{text}</p>)}</div></Section>}
    {evidence > 0 && <Collapsible defaultOpen={!many} className="mt-2">
      <CollapsibleTrigger className={triggerClass}><span className="text-xs text-muted-foreground">Policy evidence ({evidence})</span><Chevron /></CollapsibleTrigger>
      <CollapsibleContent>
        {many && action.why.length > 0 && <div className="mb-2 grid gap-1.5 text-sm">{action.why.map(text => <p key={text}>{text}</p>)}</div>}
        {shown.length > 0 && <ul className="list-none border-t p-0" aria-label="Policies">{shown.map(policy => <PolicyRow key={policy.id} policy={policy} said={action.why} />)}</ul>}
        {action.guidance.length > 0 && <ul className="list-none border-t p-0" aria-label="Recommendations">
          {action.guidance.map(item => <PlainRow key={item.id} id={item.id} text="Recommendation" statement={item.statement} path={item.path} />)}</ul>}
        {topics.length > 0 && <ul className="list-none border-t p-0" aria-label="Policies on this topic">
          {topics.map(item => <PlainRow key={item.id} id={item.id} text={item.executable ? "Executable" : "Text only"} statement={item.statement} path={item.path} />)}</ul>}
      </CollapsibleContent>
    </Collapsible>}
  </div>;
}

export function Decision({ result }: { result: DecisionResult | SimulationResult }) {
  const { trace, coverage } = result;
  const failed = result.executionStatus === "failed";
  const { failure, usage, durationMs } = trace;
  const simulation = "simulated" in result;
  const title = failed ? "Check failed" : simulation ? (result.simulated ? "Simulation allowed" : "Simulation blocked") : label(result.decision);
  const attention = failed || !["no_applicable_restriction", "informational"].includes(result.decision);
  const total = Object.values(coverage).reduce((a, b) => a + b, 0);
  const many = result.actions.length > 1;
  return <Card className="mt-4 gap-0 p-5 [overflow-wrap:anywhere]">
    <article>
      <h2 className={cn("mb-2 text-lg font-semibold", attention ? "text-destructive" : "text-success")}>{title}</h2>
      <p className="text-sm">{failure ? label(failure) : result.reason}</p>
      {result.actions.length === 0 && <p className="mt-1.5 text-sm">{result.next}</p>}
      {result.extractionIssues.length > 0 && <Notice>Some statements in the request could not be confirmed and were treated as unknown.</Notice>}
      {result.actions.map((action, index) => <ActionDetail key={index} action={action} many={many} />)}
      <p className="mt-3 text-xs text-muted-foreground">
        Checked against {coverage.executable} of {total} policies. The other {total - coverage.executable} are text only and are not evaluated.
      </p>
      <div className="mt-2 flex flex-wrap gap-x-3.5 gap-y-2 text-xs tabular-nums text-muted-foreground">
        {simulation && <span>Mock context · {trace.clock.weekday} · {result.environment}</span>}
        {!simulation && durationMs !== undefined && <span>{durationMs >= 1000 ? `${(durationMs / 1000).toFixed(2)} s` : `${durationMs} ms`}</span>}
        {usage && <span>{number.format(usage.input)} input / {number.format(usage.output)} output tokens</span>}
      </div>
      <Collapsible className="mt-2.5">
        <CollapsibleTrigger className={triggerClass}><span className="text-xs text-muted-foreground">Execution details</span><Chevron /></CollapsibleTrigger>
        <CollapsibleContent className="pb-2.5 text-sm">
          <p>{trace.clock.source === "runtime" ? "Server clock" : "Mock clock"} · {trace.clock.weekday} · {trace.clock.timeZone}</p>
          <p>{trace.approvals === "no_integration" ? "No approval integration: Recon cannot verify any approval." : "Mock approval records"}</p>
          {trace.model && <p>{trace.model}</p>}
          <ul className="mt-1.5 list-disc ps-5 text-sm">{trace.stages.map(stage => <li key={stage.name}>{label(stage.name)} · {label(stage.status)}</li>)}</ul>
        </CollapsibleContent>
      </Collapsible>
    </article>
  </Card>;
}
