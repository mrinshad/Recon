import { decisions, decisionLabels, type Decision } from "./decisions.js";
import { bindFacts, bindTrusted, type Context, type Strategy } from "./bind.js";
import { evalCondition, type Tri, type Value } from "./cel.js";
import { missingFacts, referencedFacts, type Entry, type KB, type Rule } from "./rules.js";

export { decisions, decisionLabels, type Decision };
export type Mode = "perform" | "plan" | "hypothetical" | "ask_about" | "cancelled";
export type Action = {
  label: string; mode: Mode; facts: Record<string, Value | null>; topics?: string[];
  evidence?: Record<string, { quote: string | null; grounded: boolean }>;
};

const rank = (decision: Decision) => decisions.indexOf(decision);
const worst = (items: Decision[]): Decision => items.reduce((a, b) => rank(b) < rank(a) ? b : a, "no_applicable_restriction");

type Three = "true" | "false" | "unknown" | "error";
export type Consulted = { fact: string; value: Value | "unknown"; source: "request" | "trusted"; quote?: string | null; grounded?: boolean };
export type RequirementResult = { id: string; label: string; todo?: string; state: "verified" | "missing" | "waived" | "unknown" | "error"; claimedOnly?: boolean; waivedBy?: string };
export type PolicyResult = {
  id: string; kind: Rule["kind"]; path: string; statement: string; applies: Three; error?: string;
  requirements: RequirementResult[]; prohibitions: { label: string; state: Three }[]; obligations: string[];
  exception?: "in_force" | "available_unverified"; consulted: Consulted[];
};
export type Need = { fact: string; source: "request" | "trusted"; ask: string; policies: string[] };
export type Conflict = { requirement: string; requiredBy: string; waivedBy: string; note: string };
export type ActionResult = {
  label: string; mode: Mode; decision: Decision; policies: PolicyResult[]; conflicts: Conflict[]; needs: Need[];
  guidance: { id: string; statement: string; path: string }[]; notes: string[];
  topicPolicies?: { id: string; statement: string; path: string; executable: boolean; applies?: Three }[]; coverageIncomplete?: boolean;
};
export type Coverage = Record<Entry["status"], number>;
export type RequestResult = { decision: Decision; actions: ActionResult[]; coverage: Coverage };

const asThree = (tri: Tri): Three => tri.state;
const plain = (value: unknown): Value | "unknown" => typeof value === "bigint" ? Number(value)
  : Array.isArray(value) ? value.map(item => typeof item === "bigint" ? Number(item) : item) : value === undefined ? "unknown" : value as Value;

export function evaluateAction(kb: KB, action: Action, context: Context, strategy: Strategy): ActionResult {
  const base = { label: action.label, mode: action.mode, policies: [], conflicts: [], needs: [], guidance: [], notes: [] as string[] };
  if (action.mode === "cancelled") return { ...base, decision: "no_applicable_restriction", notes: ["Cancelled action; nothing was evaluated."] };
  const { bindings, rejected } = bindFacts(kb.facts, action.facts, strategy);
  if (rejected.length) base.notes.push(`Ignored extracted values of the wrong type: ${rejected.join(", ")}.`);
  bindTrusted(kb.facts, context, bindings);
  if (action.mode === "ask_about") return informational(kb, action, bindings, base);

  const results: PolicyResult[] = [];
  for (const entry of kb.entries.values()) if (entry.status === "executable" && entry.rule) results.push(evaluatePolicy(kb, entry, entry.rule, bindings, action));
  applyExceptions(results, kb);
  const conflicts = findConflicts(results, kb);
  const needs = collectNeeds(kb, results, bindings);

  // Only mandatory policies block. An exception that is not in force simply does not waive anything.
  const applying = results.filter(result => result.kind === "mandatory" && result.applies === "true");
  const issues: Decision[] = [];
  if (results.some(result => result.applies === "error" || result.requirements.some(item => item.state === "error") || result.prohibitions.some(item => item.state === "error"))) issues.push("evaluation_error");
  if (applying.some(result => result.prohibitions.some(item => item.state === "true"))) issues.push("restricted_action");
  if (conflicts.length) issues.push("policy_conflict");
  if (applying.some(result => result.requirements.some(item => item.state === "missing"))) issues.push("approval_required");
  if (needs.length) issues.push("clarification_required");
  if (applying.some(result => result.obligations.length)) issues.push("warning");
  const decision = worst(issues);
  const guidance = results.filter(result => result.kind === "advisory" && result.applies === "true").map(({ id, statement, path }) => ({ id, statement, path }));
  if (action.mode === "hypothetical") base.notes.push("Hypothetical: evaluated as if the action were carried out.");
  return { ...base, decision, policies: results.filter(result => result.applies !== "false"), conflicts, needs, guidance };
}

function evaluatePolicy(kb: KB, entry: Entry, rule: Rule, bindings: Record<string, unknown>, action: Action): PolicyResult {
  const applies = evalCondition(kb.env, rule.applies, bindings);
  const result: PolicyResult = {
    id: entry.id, kind: rule.kind, path: entry.path, statement: entry.statement, applies: asThree(applies),
    requirements: [], prohibitions: [], obligations: [], consulted: [],
  };
  if (applies.state === "error") result.error = applies.message;
  const expressions = [rule.applies];
  if (applies.state === "true") {
    for (const item of rule.prohibits ?? []) {
      const tri = evalCondition(kb.env, item.when, bindings);
      result.prohibitions.push({ label: item.label, state: asThree(tri) }); expressions.push(item.when);
    }
    for (const item of rule.requires ?? []) {
      const tri = evalCondition(kb.env, item.satisfied, bindings); expressions.push(item.satisfied);
      const state = tri.state === "true" ? "verified" : tri.state === "false" ? "missing" : tri.state;
      // A claim ("the on-call approved it") is recorded but can never satisfy a requirement.
      result.requirements.push({ id: item.id, label: item.label, ...(item.todo && { todo: item.todo }), state, ...(state === "missing" && item.claim && bindings[item.claim] === true ? { claimedOnly: true } : {}) });
    }
    result.obligations = rule.obligations ?? [];
  }
  const claims = applies.state === "true" ? (rule.requires ?? []).flatMap(item => item.claim ? [item.claim] : []) : [];
  for (const name of new Set([...expressions.flatMap(expression => referencedFacts(expression, kb.facts)), ...claims])) {
    const def = kb.facts.get(name)!;
    const found = action.evidence?.[name];
    result.consulted.push({ fact: name, value: plain(bindings[name]), source: def.source, ...(found ? { quote: found.quote, grounded: found.grounded } : {}) });
  }
  return result;
}

// An exception takes effect only when it applies AND its own requirements are verified. It waives named requirements
// of the policies it explicitly points at, and nothing else.
function applyExceptions(results: PolicyResult[], kb: KB): void {
  for (const exception of results) {
    const rule = kb.entries.get(exception.id)?.rule;
    if (rule?.kind !== "exception" || exception.applies !== "true") continue;
    const inForce = exception.requirements.every(item => item.state === "verified") && exception.prohibitions.every(item => item.state === "false");
    exception.exception = inForce ? "in_force" : "available_unverified";
    if (!inForce) continue;
    for (const target of results) {
      if (!rule.exceptionTo?.includes(target.id)) continue;
      for (const item of target.requirements) if (rule.waives?.includes(item.id) && item.state !== "verified") { item.state = "waived"; item.waivedBy = exception.id; }
    }
  }
}

// Conflict = one applicable policy requires X while another applicable policy waives X, with no reviewed exceptionTo link.
// Recon reports it. It never decides which policy wins.
function findConflicts(results: PolicyResult[], kb: KB): Conflict[] {
  const conflicts: Conflict[] = [];
  for (const waiver of results) {
    const rule = kb.entries.get(waiver.id)?.rule;
    if (!rule?.waives?.length || waiver.applies !== "true" || rule.kind === "advisory") continue;
    for (const target of results) {
      if (target.id === waiver.id || target.kind !== "mandatory" || target.applies !== "true") continue;
      for (const item of target.requirements) {
        if (rule.waives.includes(item.id) && item.state !== "verified" && !rule.exceptionTo?.includes(target.id)) {
          conflicts.push({ requirement: item.id, requiredBy: target.id, waivedBy: waiver.id,
            note: `${target.id} requires "${item.label}" while ${waiver.id} waives it. Recon does not rank policies; confirm with the policy owners.` });
        }
      }
    }
  }
  return conflicts;
}

function collectNeeds(kb: KB, results: PolicyResult[], bindings: Record<string, unknown>): Need[] {
  const needs = new Map<string, Need>();
  const add = (fact: string, id: string): void => {
    const def = kb.facts.get(fact); if (!def) return;
    // A trusted lookup that cannot resolve because its key was never stated: ask for the key.
    if (def.resolve?.from === "lookup" && !(def.resolve.by in bindings)) return add(def.resolve.by, id);
    const known = needs.get(fact) ?? { fact, source: def.source, ask: def.ask ?? `Recon has no verified value for "${fact}".`, policies: [] };
    if (!known.policies.includes(id)) known.policies.push(id);
    needs.set(fact, known);
  };
  const blocked = (rule: Rule) => results.some(target => rule.exceptionTo?.includes(target.id)
    && target.requirements.some(item => item.state === "missing" && rule.waives?.includes(item.id)));
  for (const result of results) {
    const rule = kb.entries.get(result.id)?.rule; if (!rule || rule.kind === "advisory") continue;
    if (result.applies === "unknown") {
      // An exception only needs facts when something it could waive is actually blocked.
      if (rule.kind === "exception" && !blocked(rule)) continue;
      for (const fact of missingFacts(rule.applies, bindings, kb.facts)) add(fact, result.id);
    }
    if (result.applies !== "true") continue;
    // Once an action is prohibited, further questions about the same policy cannot change the outcome.
    if (result.prohibitions.some(item => item.state === "true")) continue;
    (rule.prohibits ?? []).forEach((item, index) => { if (result.prohibitions[index]?.state === "unknown") for (const fact of missingFacts(item.when, bindings, kb.facts)) add(fact, result.id); });
    (rule.requires ?? []).forEach((item, index) => { if (result.requirements[index]?.state === "unknown") for (const fact of missingFacts(item.satisfied, bindings, kb.facts)) add(fact, result.id); });
  }
  return [...needs.values()];
}

function informational(kb: KB, action: Action, bindings: Record<string, unknown>, base: Omit<ActionResult, "decision">): ActionResult {
  const wanted = new Set(action.topics ?? []);
  const topicPolicies = [...kb.entries.values()].filter(entry => entry.topics.some(topic => wanted.has(topic))).map(entry => ({
    id: entry.id, statement: entry.statement, path: entry.path, executable: entry.status === "executable",
    ...(entry.rule ? { applies: asThree(evalCondition(kb.env, entry.rule.applies, bindings)) } : {}),
  }));
  const notes = topicPolicies.length ? [] : ["No policy is filed under the requested topics, so Recon cannot say that nothing applies."];
  return { ...base, decision: "informational", topicPolicies, coverageIncomplete: topicPolicies.length === 0, notes };
}

export function evaluateRequest(kb: KB, actions: Action[], context: Context, strategy: Strategy): RequestResult {
  const results = actions.map(action => evaluateAction(kb, action, context, strategy));
  const coverage: Coverage = { executable: 0, "text-only": 0, unreviewed: 0, stale: 0, invalid: 0 };
  for (const entry of kb.entries.values()) coverage[entry.status]++;
  return { decision: worst(results.map(result => result.decision)), actions: results, coverage };
}
