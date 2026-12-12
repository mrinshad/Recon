import { useMutation } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { post } from "@/api";
import { activeRequestFields, useSettings } from "@/store";
import { decisionSchema, type ProgressStage } from "../../src/result";
import type { Scenario } from "../../src/scenario.js";
import { Decision } from "./components/Decision";
import { ProviderDialog } from "./components/ProviderDialog";
import { RequestProgress, ResultSkeleton } from "./components/RequestProgress";
import { ResultBoundary } from "./components/ResultBoundary";
import { SimulationForm } from "./components/SimulationForm";

export function App() {
  const { mode, request, scenario } = useSettings();
  const active = useRef(false);
  const [stage, setStage] = useState<ProgressStage>("connecting");
  const run = useMutation({
    mutationFn: (submitted: string) => post("/api/decision", {
      request: submitted, scenario: { mode: "live", environment: "production" } satisfies Scenario, ...activeRequestFields(),
    }, decisionSchema, setStage),
    onSettled: () => { active.current = false; },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || !request.trim()) return;
    active.current = true;
    setStage("connecting");
    run.mutate(request.trim());
  }
  return <>
    <header className="border-b">
      <div className="mx-auto flex min-h-16 w-[min(680px,calc(100%-32px))] items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight">Recon</h1>
        <div className="flex items-center gap-2.5">
          <ToggleGroup type="single" variant="outline" aria-label="Mode" value={mode}
            onValueChange={value => { if (value === "live" || value === "simulation") useSettings.setState({ mode: value }); }}>
            <ToggleGroupItem value="live">Live</ToggleGroupItem>
            <ToggleGroupItem value="simulation">Simulation</ToggleGroupItem>
          </ToggleGroup>
          <ProviderDialog />
        </div>
      </div>
    </header>
    <main className="mx-auto w-[min(680px,calc(100%-32px))] py-12">
      {mode === "live" ? <>
        <Card className="gap-0 p-0">
          <form onSubmit={submit}>
            <Textarea aria-label="Ask about Northwind policy" placeholder="Ask about Northwind policy…" required maxLength={4000} value={request}
              className="min-h-28 resize-y rounded-b-none border-0 bg-transparent p-4 shadow-none focus-visible:ring-0"
              onChange={e => useSettings.setState({ request: e.target.value })} />
            <div className="flex justify-end gap-3 px-3 py-2.5">
              <Button type="submit" disabled={run.isPending || !request.trim()}>
                {run.isPending && <Spinner aria-hidden />}{run.isPending ? "Checking…" : "Ask Recon"}
              </Button>
            </div>
          </form>
        </Card>
        {run.isPending && <><RequestProgress stage={stage} /><ResultSkeleton /></>}
        <div aria-live="polite">
          {run.isError && <Alert variant="destructive" className="mt-3"><AlertDescription>{run.error.message}</AlertDescription></Alert>}
          {run.data && <>
            {run.variables !== request.trim() && <Alert role="note" className="mt-3"><AlertDescription>Result for the previous prompt.</AlertDescription></Alert>}
            <ResultBoundary key={run.submittedAt}><Decision result={run.data} /></ResultBoundary>
          </>}
        </div>
      </> : <SimulationForm scenario={scenario} />}
    </main>
  </>;
}
