import { Check, ChevronDown, Circle } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { ProgressStage } from "../../../src/result";

const progressSteps = [
  { id: "connecting", text: "Connecting to Recon", detail: "Sending your request through MCP." },
  { id: "interpreting", text: "Interpreting your request", detail: "Splitting it into actions and extracting the facts policies ask about." },
  { id: "checking_policies", text: "Checking Northwind policy", detail: "Evaluating each action against the rules, with Recon's own clock and records." },
] as const;

export function RequestProgress({ stage }: { stage: ProgressStage }) {
  const found = progressSteps.findIndex(step => step.id === stage);
  const index = Math.max(found, 0);
  const current = progressSteps[index]!;
  return <Card className="mt-4 gap-0 p-0">
    <Progress value={Math.round(((index + 1) / progressSteps.length) * 100)} aria-label="Request progress bar" className="h-1 rounded-b-none" />
    <Collapsible defaultOpen>
      <CollapsibleTrigger aria-label="Request progress" className="group flex w-full items-center gap-2.5 px-4 py-3.5 text-left text-sm">
        <Spinner aria-hidden className="size-4 text-primary motion-reduce:animate-none" />
        <span role="status">{current.text}</span>
        <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          Progress<ChevronDown aria-hidden className="size-4 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pb-3.5 text-sm text-muted-foreground">
        <p>{current.detail}</p>
        <ol className="mt-2 list-none p-0">{progressSteps.map((step, stepIndex) => <li key={step.id}
          aria-current={stepIndex === index ? "step" : undefined}
          className={cn("flex items-center gap-2 py-1", stepIndex === index && "text-primary")}>
          {stepIndex < index ? <Check aria-hidden className="size-4 text-success" />
            : stepIndex === index ? <Spinner aria-hidden className="size-4 motion-reduce:animate-none" />
            : <Circle aria-hidden className="size-4 opacity-50" />}
          {step.text}
          <span className="ml-auto text-xs">{stepIndex < index ? "Done" : stepIndex === index ? "In progress" : "Waiting"}</span>
        </li>)}</ol>
      </CollapsibleContent>
    </Collapsible>
  </Card>;
}

// Shaped like the Decision card so the page does not jump when the result arrives.
export function ResultSkeleton() {
  return <Card aria-hidden className="mt-4 gap-3 p-5">
    <Skeleton className="h-6 w-1/3 motion-reduce:animate-none" />
    <Skeleton className="h-4 w-full motion-reduce:animate-none" />
    <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
  </Card>;
}
