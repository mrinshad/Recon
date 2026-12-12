import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { Environment } from "@marcbachmann/cel-js";
import { z } from "zod";
import { bindFacts, type Strategy } from "./bind.js";
import { evalCondition, lintCondition, makeEnv, type FactType, type Value } from "./cel.js";

// ---- Rule format: reviewed JSON next to the Markdown policy text --------------------------------------------
const ident = z.string().regex(/^[a-z][a-z0-9_]*$/);
const value = z.union([z.boolean(), z.number().int(), z.string(), z.array(z.number().int())]);
const factDef = z.strictObject({
  type: z.enum(["bool", "int", "string", "list<int>"]),
  source: z.enum(["request", "trusted"]).default("request"),
  activity: z.boolean().optional(), // bool gating activity: omitted from a request means "not happening" (see strategies)
  ask: z.string().optional(), // question the extractor answers (request) or the user is asked when unknown
  resolve: z.union([
    z.strictObject({ from: z.literal("context"), key: z.string() }),
    z.strictObject({ from: z.literal("record"), name: z.string(), scope: z.array(z.string()).optional() }),
    z.strictObject({ from: z.literal("lookup"), map: z.string(), by: ident }),
  ]).optional(),
});
// `todo` is the imperative step shown to the person when the requirement is missing; without it Recon says what is still needed.
const requirement = z.strictObject({ id: ident, label: z.string(), satisfied: z.string(), claim: ident.optional(), todo: z.string().optional() });
const example = z.strictObject({
  name: z.string(), facts: z.record(ident, value.nullable()), trusted: z.record(ident, value).optional(),
  expect: z.strictObject({ applies: z.union([z.boolean(), z.literal("unknown")]), missing: z.array(ident).optional() }),
});
export const ruleSchema = z.strictObject({
  kind: z.enum(["mandatory", "advisory", "exception"]),
  topics: z.array(z.string()).optional(),
  facts: z.record(ident, factDef).optional(),
  applies: z.string(),
  prohibits: z.array(z.strictObject({ label: z.string(), when: z.string() })).optional(),
  requires: z.array(requirement).optional(),
  obligations: z.array(z.string()).optional(),
  exceptionTo: z.array(z.string()).optional(),
  waives: z.array(ident).optional(),
  examples: z.array(example).min(1),
  reviewed: z.strictObject({ by: z.string(), hash: z.string() }).optional(),
});
export type Rule = z.infer<typeof ruleSchema>;
export type FactDef = z.infer<typeof factDef>;
export type Status = "executable" | "text-only" | "unreviewed" | "stale" | "invalid";
export type Entry = { id: string; path: string; statement: string; topics: string[]; status: Status; reasons: string[]; rule?: Rule };
export type KB = {
  entries: Map<string, Entry>; facts: Map<string, FactDef>; env: Environment; topics: Set<string>; problems: string[];
};

// ---- Review stamp: any edit to the policy text or to the rule invalidates the stamp -------------------------
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const canonical = (input: unknown): string => Array.isArray(input) ? `[${input.map(canonical).join(",")}]`
  : input && typeof input === "object" ? `{${Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`
  : JSON.stringify(input);
export function reviewHash(raw: string, rule: unknown): string {
  const { reviewed: _reviewed, ...rest } = (rule ?? {}) as Record<string, unknown>;
  return createHash("sha256").update(`${squash(raw)}\n${canonical(rest)}`).digest("hex").slice(0, 16);
}

// ---- Reading policies (Markdown sections headed by an ID) and rule files -------------------------
type Source = { id: string; path: string; statement: string; raw: string; stem: string };
const idPattern = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const files = (dir: string, suffix: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(item =>
  item.isDirectory() ? files(join(dir, item.name), suffix) : item.name.endsWith(suffix) ? [join(dir, item.name)] : []).sort();

export function readPolicies(root: string): Source[] {
  const found: Source[] = [];
  for (const file of files(root, ".md")) {
    const text = readFileSync(file, "utf8");
    const path = relative(join(root, ".."), file);
    const stem = basename(file, ".md").toLowerCase();
    let current: { id: string; lines: string[] } | undefined;
    const close = () => { if (current) found.push({ id: current.id, path, statement: squash(current.lines.join(" ")), raw: current.lines.join(" "), stem }); current = undefined; };
    for (const line of text.split("\n")) {
      const heading = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
      if (heading) { close(); if (heading[1]!.length >= 2 && heading[1]!.length <= 3 && idPattern.test(heading[2]!)) current = { id: heading[2]!, lines: [] }; }
      else current?.lines.push(line);
    }
    close();
  }
  return found;
}

export const ruleFiles = (root: string): string[] => files(root, ".rules.json");

function readRules(root: string, problems: string[]): Map<string, unknown> {
  const rules = new Map<string, unknown>();
  for (const file of ruleFiles(root)) {
    try {
      for (const [id, rule] of Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)) {
        if (rules.has(id)) problems.push(`${id}: rule defined twice`); else rules.set(id, rule);
      }
    } catch (error) { problems.push(`${relative(root, file)}: ${error instanceof Error ? error.message : "unreadable"}`); }
  }
  return rules;
}

// ---- Loading: lint to a fixed point so one bad rule cannot leave others depending on it ----------------------
const kindOfPrefix = (statement: string) => /^Mandatory\./.test(statement) ? "mandatory" : /^Advisory\./.test(statement) ? "advisory"
  : /^Explicit exception\./.test(statement) ? "exception" : /^Priority\./.test(statement) ? "priority" : undefined;

export function loadKnowledge(root: string): KB {
  const problems: string[] = [];
  const entries = new Map<string, Entry>();
  const sources = readPolicies(root);
  for (const source of sources) {
    const seen = entries.get(source.id);
    if (seen) {
      if (seen.statement !== source.statement) { seen.status = "invalid"; seen.reasons.push(`duplicate id with different text in ${source.path}`); }
      continue;
    }
    entries.set(source.id, { id: source.id, path: source.path, statement: source.statement, topics: [source.stem], status: "text-only", reasons: [] });
  }
  const raws = new Map(sources.map(source => [source.id, source.raw]));
  const candidates = new Map<string, Rule>();
  for (const [id, input] of readRules(root, problems)) {
    const entry = entries.get(id);
    if (!entry) { problems.push(`${id}: rule has no policy text (orphan)`); continue; }
    if (entry.status === "invalid") continue;
    const parsed = ruleSchema.safeParse(input);
    if (!parsed.success) { entry.status = "invalid"; entry.reasons = parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`); continue; }
    const rule = parsed.data;
    const prefix = kindOfPrefix(entry.statement);
    if (prefix && prefix !== rule.kind) { entry.status = "invalid"; entry.reasons = [`text says ${prefix}, rule says ${rule.kind}`]; continue; }
    if (!rule.reviewed) { entry.status = "unreviewed"; entry.reasons = ["rule has no review stamp"]; continue; }
    if (rule.reviewed.hash !== reviewHash(raws.get(id) ?? "", rule)) { entry.status = "stale"; entry.reasons = ["policy text or rule changed since it was reviewed"]; continue; }
    entry.rule = rule; entry.topics.push(...(rule.topics ?? []));
    candidates.set(id, rule);
  }

  let facts = new Map<string, FactDef>();
  let env = makeEnv([]);
  const reject = (id: string, reason: string) => { const entry = entries.get(id)!; entry.status = "invalid"; entry.reasons.push(reason); delete entry.rule; candidates.delete(id); };
  for (let changed = true; changed;) {
    changed = false;
    facts = new Map();
    const owners = new Map<string, string>();
    for (const [id, rule] of [...candidates].sort(([a], [b]) => a.localeCompare(b))) {
      for (const [name, def] of Object.entries(rule.facts ?? {})) {
        const known = facts.get(name);
        if (known && canonical(known) !== canonical(def)) { reject(id, `fact ${name} is defined differently by ${owners.get(name)}`); changed = true; break; }
        facts.set(name, def); owners.set(name, id);
      }
    }
    if (changed) continue;
    env = makeEnv([...facts].map(([name, def]) => [name, def.type] as [string, FactType]));
    for (const [id, rule] of [...candidates]) {
      const errors = lintRule(rule, facts, env, candidates, entries);
      if (errors.length) { for (const error of errors) reject(id, error); changed = true; }
    }
    if (changed) continue;
    for (const [id, rule] of [...candidates]) {
      const errors = runExamples(rule, facts, env);
      if (errors.length) { for (const error of errors) reject(id, error); changed = true; }
    }
  }
  for (const [id] of candidates) entries.get(id)!.status = "executable";
  const topics = new Set([...entries.values()].flatMap(entry => entry.topics));
  return { entries, facts, env, topics, problems };
}

function lintRule(rule: Rule, facts: Map<string, FactDef>, env: Environment, rules: Map<string, Rule>, entries: Map<string, Entry>): string[] {
  const errors: string[] = [];
  const check = (where: string, expression: string) => { const error = lintCondition(env, expression); if (error) errors.push(`${where}: ${error}`); };
  check("applies", rule.applies);
  for (const item of rule.prohibits ?? []) check(`prohibits "${item.label}"`, item.when);
  for (const item of rule.requires ?? []) {
    check(`requires ${item.id}`, item.satisfied);
    if (item.claim && !(facts.get(item.claim)?.type === "bool" && facts.get(item.claim)?.source === "request")) errors.push(`requires ${item.id}: claim must be a declared bool request fact`);
  }
  for (const [name, def] of Object.entries(rule.facts ?? {})) {
    if (def.source === "request" && !def.ask) errors.push(`fact ${name}: request facts need an ask question`);
    if (def.source === "trusted" && !def.resolve) errors.push(`fact ${name}: trusted facts need a resolve rule`);
    if (def.source === "request" && def.resolve) errors.push(`fact ${name}: request facts cannot have a resolve rule`);
    if (def.resolve?.from === "record" && def.type !== "bool") errors.push(`fact ${name}: record facts are bool`);
    if (def.resolve?.from === "lookup" && facts.get(def.resolve.by)?.type !== "string") errors.push(`fact ${name}: lookup key ${def.resolve.by} must be a string fact`);
  }
  if (rule.kind === "exception") {
    if (!rule.exceptionTo?.length) errors.push("an exception must name the policies it is an exception to");
    for (const target of rule.exceptionTo ?? []) if (!entries.has(target)) errors.push(`exceptionTo ${target}: no such policy`);
    for (const waived of rule.waives ?? []) {
      if (!(rule.exceptionTo ?? []).some(target => rules.get(target)?.requires?.some(item => item.id === waived))) errors.push(`waives ${waived}: not a requirement of ${(rule.exceptionTo ?? []).join(", ")}`);
    }
  } else {
    if (rule.exceptionTo?.length) errors.push("only an exception may use exceptionTo");
    for (const waived of rule.waives ?? []) if (![...rules.values()].some(other => other.requires?.some(item => item.id === waived))) errors.push(`waives ${waived}: no policy has that requirement`);
  }
  if (rule.kind === "advisory" && (rule.prohibits?.length || rule.requires?.length || rule.obligations?.length)) errors.push("advisory policies cannot prohibit, require or oblige");
  return errors;
}

function runExamples(rule: Rule, facts: Map<string, FactDef>, env: Environment): string[] {
  const errors: string[] = [];
  for (const item of rule.examples) {
    const bound = bindFacts(facts, item.facts as Record<string, Value | null>, "typed");
    for (const [name, trusted] of Object.entries(item.trusted ?? {})) bound.bindings[name] = trusted;
    const result = evalCondition(env, rule.applies, bound.bindings);
    const actual = result.state === "true" ? true : result.state === "false" ? false : result.state;
    if (actual !== item.expect.applies) errors.push(`example "${item.name}": expected applies=${String(item.expect.applies)}, got ${String(actual)}`);
    else if (item.expect.missing && result.state === "unknown" && canonical([...item.expect.missing].sort()) !== canonical(missingFacts(rule.applies, bound.bindings, facts).sort()))
      errors.push(`example "${item.name}": expected missing ${item.expect.missing.join(",")}`);
  }
  return errors;
}

// Facts an expression refers to that have no value yet.
export function referencedFacts(expression: string, facts: Map<string, FactDef>): string[] {
  return [...new Set(expression.match(/\b[a-z][a-z0-9_]*\b/g) ?? [])].filter(name => facts.has(name));
}
export const missingFacts = (expression: string, bindings: Record<string, unknown>, facts: Map<string, FactDef>) =>
  referencedFacts(expression, facts).filter(name => !(name in bindings));
export type { Strategy };
