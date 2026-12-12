import { useMutation } from "@tanstack/react-query";
import { useRef, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { post } from "@/api";
import { useSettings, type MockScenario } from "@/store";
import { simulationSchema } from "../../../src/result";
import { Decision } from "./Decision";
import { ResultBoundary } from "./ResultBoundary";

function Field<T extends string>({ id, text, value, onChange, options, wide }: {
  id: string; text: string; value: T | undefined; onChange: (value: T) => void; options: [T, string][]; wide?: boolean;
}) {
  return <div className={wide ? "col-span-2 grid gap-1.5" : "grid gap-1.5"}>
    <Label htmlFor={id} className="text-xs text-muted-foreground">{text}</Label>
    <Select value={value} onValueChange={next => onChange(next as T)}>
      <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(([option, name]) => <SelectItem key={option} value={option}>{name}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}

export function SimulationForm({ scenario }: { scenario: MockScenario }) {
  const active = useRef(false);
  const run = useMutation({
    mutationFn: (submitted: MockScenario) => post("/api/simulate", submitted, simulationSchema),
    onSettled: () => { active.current = false; },
  });
  const update = (fields: Partial<MockScenario>) => {
    useSettings.setState({ scenario: { ...scenario, ...fields } });
    run.reset();
  };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    active.current = true;
    run.mutate(scenario);
  }
  return <>
    <Card className="p-4">
      <form onSubmit={submit}>
        <fieldset disabled={run.isPending} className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-3.5 font-semibold">Mock release</legend>
          <div className="grid grid-cols-2 gap-3">
            <Field wide id="sim-example" text="Scenario" value={scenario.example} onChange={example => update({ example })} options={[
              ["maya", "Release sign-off"], ["security_migration", "Auth change + destructive migration"], ["incident_transfer", "Emergency release + data transfer"]]} />
            <Field id="sim-day" text="Day" value={scenario.day} onChange={day => update({ day })} options={[["friday", "Friday"], ["thursday", "Thursday"]]} />
            <Field id="sim-env" text="Environment" value={scenario.environment} onChange={environment => update({ environment })}
              options={[["production", "Production"], ["staging", "Staging"]]} />
            <Field wide id="sim-approval" text="On-call sign-off" value={scenario.approval} onChange={approval => update({ approval })} options={[
              ["missing", "Missing"], ["matching", "Verified for this release"], ["different_environment", "Verified for another environment"],
              ["expired", "Expired"], ["revoked", "Revoked"]]} />
          </div>
          {scenario.example === "security_migration" && <p className="mt-3 text-xs text-muted-foreground">Mock records: security review verified, backup missing.</p>}
          {scenario.example === "incident_transfer" && <p className="mt-3 text-xs text-muted-foreground">Mock records: incident approval verified, data destination unapproved.</p>}
          <div className="flex items-center justify-end gap-3 pt-4">
            <span className="mr-auto text-xs text-muted-foreground">No deployment</span>
            <Button type="submit">{run.isPending && <Spinner aria-hidden />}{run.isPending ? "Checking…" : "Run simulation"}</Button>
          </div>
        </fieldset>
      </form>
    </Card>
    <div aria-live="polite">
      {run.isError && <Alert variant="destructive" className="mt-3"><AlertDescription>{run.error.message}</AlertDescription></Alert>}
      {run.data && <ResultBoundary key={run.submittedAt}><Decision result={run.data} /></ResultBoundary>}
    </div>
  </>;
}
