import { performance } from "node:perf_hooks";
import { z } from "zod";
import type { Ask, Completion, ModelFailure } from "./completion.js";
import type { Context } from "./engine/bind.js";
import type { Value } from "./engine/cel.js";
import { decisionLabels, decisions, evaluateRequest, type Action, type ActionResult, type Decision, type RequestResult } from "./engine/evaluate.js";
import { extractionPrompt, extractionSchema, validateExtraction } from "./engine/extract.js";
import type { KB } from "./engine/rules.js";
import type { DecisionResult, ProgressStage } from "./result.js";

export const environmentSchema = z.enum(["production", "staging"]);
export const releaseIdSchema = z.string().trim().min(1).max(120);
export const releaseSchema = z.strictObject({ id: releaseIdSchema, environment: environmentSchema });
export type Release = z.infer<typeof releaseSchema>;

// The server's view of the world: the clock and whatever approvals it can verify. Nothing in a request can change it.
// Recon has no approval integration, so a live context carries no verified approvals at all.
export type Runtime = Context & { clockSource: "runtime" | "mock_fixture"; approvals: "no_integration" | "mock_fixture" };

export function runtimeContext(): Runtime {
  const timeZone = process.env.RECON_TIME_ZONE ?? "UTC";
  new Intl.DateTimeFormat("en", { timeZone }); // fails fast on an invalid zone
  return { now: new Date().toISOString(), timeZone, clockSource: "runtime", approvals: "no_integration" };
}

// Facts a person's request may leave out are read as "not happening" only for gating questions (see src/engine/bind.ts).
const strategy = "typed";
const scoped = (runtime: Runtime, release?: Release): Context => ({ ...runtime, ...(release && { scope: { ...runtime.scope, release: release.id, environment: release.environment } }) });

const failureGuidance: Partial<Record<ModelFailure, string>> = {
  output_limit: "The model response was cut off, so the policy check is incomplete. Split the request into smaller actions and check again.",
  unexpected_tool_activity: "Codex reported activity outside the allowed extraction workflow. Retry the request or choose another provider.",
  missing_codex: "Install and sign into the Codex CLI, or choose an API provider in Settings.",
  missing_credentials: "Configure the selected provider’s server-side settings, or choose another provider.",
  rate_limit: "The model provider returned HTTP 429. Check its rate limits and available quota before retrying.",
  billing_error: "Check billing and available quota for the selected provider before retrying.",
};

const plainStatement = (statement: string) => statement.replace(/^(Mandatory|Advisory|Explicit exception|Priority)\.\s*/, "");

// Deterministic wording: the model never writes the answer, so the answer cannot drift from the evaluation.
// Everything shown comes from the policies themselves: their statements, their requirements and their recommendations.
const lower = (text: string) => /^[A-Z]{2,}/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1);

function describe(action: ActionResult) {
  const findings: string[] = [];
  const steps: string[] = [];
  const why: string[] = [];
  const consider = action.guidance.map(item => plainStatement(item.statement));
  if (action.mode === "cancelled") return { findings: ["This action was cancelled, so Recon did not evaluate it."], steps, why, consider };
  if (action.mode === "ask_about") {
    const policies = action.topicPolicies ?? [];
    findings.push(policies.length ? `Policies on this topic: ${policies.map(item => item.id).join(", ")}.` : "No policy is filed under this topic.");
    const unchecked = policies.filter(item => !item.executable);
    if (unchecked.length) findings.push(`${unchecked.length} of them are text-only: Recon shows their text but cannot evaluate them.`);
    steps.push(policies.length ? "Read the policies listed below." : "Ask the policy owners; Recon cannot say that nothing applies.");
    return { findings, steps, why, consider };
  }
  for (const policy of action.policies) {
    const prohibited = policy.prohibitions.some(item => item.state === "true");
    let drives = false;
    for (const item of policy.prohibitions) if (item.state === "true") { findings.push(`${item.label} (${policy.id}).`); steps.push("Do not proceed with that part of the action."); drives = true; }
    if (policy.error) findings.push(`A rule in ${policy.id} could not be evaluated (${policy.error}). Treat the result as incomplete.`);
    for (const item of policy.requirements) {
      if (item.state === "missing" && !prohibited) {
        findings.push(`${policy.id} requires ${lower(item.label)}. Recon has no verified record of it${item.claimedOnly ? "; the request says it exists, but a statement is not verification" : ""}.`);
        steps.push(item.todo ?? `Still needed: ${item.label}.`);
        drives = true;
      }
      if (item.state === "waived") findings.push(`${item.waivedBy} waives "${lower(item.label)}" for ${policy.id}.`);
      if (item.state === "error") findings.push(`A requirement of ${policy.id} could not be evaluated. Treat the result as incomplete.`);
    }
    if (policy.applies === "true" && policy.obligations.length) {
      findings.push(`${policy.id} applies to this action. Recon cannot tell whether it is already met.`);
      steps.push(...policy.obligations);
      drives = true;
    }
    if (policy.kind === "mandatory" && policy.applies === "true" && !policy.error && !policy.prohibitions.some(item => item.state !== "false")
      && policy.requirements.length && policy.requirements.every(item => item.state === "verified")) findings.push(`The requirements of ${policy.id} are met.`);
    if (drives) why.push(plainStatement(policy.statement));
  }
  for (const conflict of action.conflicts) { findings.push(conflict.note); steps.push("Confirm with the policy owners how these requirements apply together."); }
  if (!findings.length) findings.push(action.needs.length ? "Recon needs more information before it can decide." : "No restriction found among the policies Recon can evaluate.");
  if (!steps.length && !action.needs.length) steps.push("Follow the usual process for this task.");
  return { findings, steps: [...new Set(steps)], why: [...new Set(why)], consider };
}

function summarize(result: RequestResult) {
  const actions = result.actions.map(action => {
    const { findings, steps, why, consider } = describe(action);
    return { ...action, answer: findings.join(" "), next: [...steps, ...action.needs.map(need => need.ask)].join(" "), steps, why, consider };
  });
  let reason: string, next: string;
  if (actions.length === 1) ({ answer: reason, next } = actions[0]!);
  else {
    const counts = new Map<Decision, number>();
    for (const action of actions) counts.set(action.decision, (counts.get(action.decision) ?? 0) + 1);
    reason = `${actions.length} actions assessed. ${decisions.filter(item => counts.has(item)).map(item => `${decisionLabels[item]}: ${counts.get(item)}`).join(", ")}.`;
    next = "Follow the next steps listed under each action.";
  }
  return { decision: result.decision, reason, next, actions, coverage: result.coverage };
}

function traceFor(runtime: Runtime, started: number, stages: DecisionResult["trace"]["stages"], extra: Partial<DecisionResult["trace"]> = {}): DecisionResult["trace"] {
  const weekday = new Intl.DateTimeFormat("en", { weekday: "short", timeZone: runtime.timeZone ?? "UTC" }).format(new Date(runtime.now));
  return {
    clock: { at: new Date(runtime.now).toISOString(), timeZone: runtime.timeZone ?? "UTC", weekday, source: runtime.clockSource },
    approvals: runtime.approvals, durationMs: Math.round(performance.now() - started), stages, ...extra,
  };
}

export async function advise(request: string, runtime: Runtime, kb: KB, ask: Ask, release?: Release,
  reportProgress?: (stage: Exclude<ProgressStage, "connecting">) => void): Promise<DecisionResult> {
  const started = performance.now();
  let completion: Completion | undefined;
  let failure: ModelFailure | undefined;
  let actions: Action[] = [];
  let issues: string[] = [];
  try {
    reportProgress?.("interpreting");
    completion = await ask(extractionPrompt(kb), request, extractionSchema);
    failure = completion.failure;
    if (!failure) {
      const checked = validateExtraction(kb, request, completion.output);
      if (checked.actions.length) { actions = checked.actions; issues = checked.issues; } else failure = "malformed_output";
    }
  } catch {
    failure = "model_failure";
  }
  const extractionMs = Math.round(performance.now() - started);
  if (!failure) reportProgress?.("checking_policies");
  const modelTrace = {
    ...(completion?.model && { model: completion.model }), ...(completion?.usage && { usage: completion.usage }),
    ...(completion?.timing && { modelTiming: completion.timing }), ...(failure && { failure }), ...(failure && completion?.detail && { failureDetail: completion.detail }),
  };
  const stages = [
    { name: "extraction", status: failure ? "failed" : "completed", durationMs: extractionMs },
    { name: "policy_evaluation", status: failure ? "skipped" : "completed" },
  ];
  if (failure) {
    const coverage = evaluateRequest(kb, [], runtime, strategy).coverage;
    return { decision: "clarification_required", executionStatus: "failed", reason: "Recon could not read the request reliably.",
      next: failureGuidance[failure] ?? "Resolve the model error before relying on policy guidance.", actions: [], coverage,
      extractionIssues: [], trace: traceFor(runtime, started, stages, modelTrace) };
  }
  const summary = summarize(evaluateRequest(kb, actions, scoped(runtime, release), strategy));
  return { ...summary, executionStatus: "completed", extractionIssues: issues, trace: traceFor(runtime, started, stages, modelTrace) };
}

// A release described by the caller instead of by a model. No inference, no deployment.
export type ReleaseFacts = { auth?: boolean | undefined; destructive?: boolean | undefined; emergency?: boolean | undefined; customerData?: boolean | undefined; rollback?: boolean | undefined; destination?: string | undefined };
export function simulateRelease(environment: Release["environment"], runtime: Runtime, kb: KB, releaseId?: string, given: ReleaseFacts = {}) {
  const started = performance.now();
  const facts: Record<string, Value | null> = { releasing: true };
  const names = { auth: "changes_auth", destructive: "destructive_migration", emergency: "emergency", customerData: "transfers_customer_data", rollback: "rolls_back" } as const;
  for (const [key, fact] of Object.entries(names)) if (given[key as keyof typeof names] !== undefined) facts[fact] = given[key as keyof typeof names]!;
  if (given.destination) facts.destination = given.destination;
  const action: Action = { label: "Release", mode: "perform", facts };
  const summary = summarize(evaluateRequest(kb, [action], scoped(runtime, releaseId === undefined ? undefined : { id: releaseId, environment }), strategy));
  return {
    ...summary, mode: "simulation" as const, environment, simulated: summary.decision === "no_applicable_restriction",
    executionStatus: "completed" as const, extractionIssues: [] as string[],
    trace: traceFor(runtime, started, [{ name: "policy_evaluation", status: "completed" }]),
  };
}
