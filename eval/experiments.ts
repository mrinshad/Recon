import { performance } from "node:perf_hooks";
import { evaluateRequest, decisions, type Action } from "../src/engine/evaluate.js";
import { extractionPrompt } from "../src/engine/extract.js";
import type { Strategy } from "../src/engine/bind.js";
import type { Value } from "../src/engine/cel.js";
import { loadKnowledge } from "../src/engine/rules.js";
import { contextFor, dense, knowledgeDir, northwind } from "./support.js";
import { oracle } from "./oracle.js";

// No model is called here. A "perfect extractor" reports the oracle facts; faults are then injected into that output.
const kb = northwind();
const rank = (decision: string) => decisions.indexOf(decision as never);
const activities = [...kb.facts].filter(([, def]) => def.source === "request" && def.activity).map(([name]) => name);
type Facts = Record<string, Value | null>;
// "screened" uses dense extraction (every gating question answered) and treats an omitted answer as unknown.
const strategies: { name: string; strategy: Strategy; shape: (facts: Facts) => Facts }[] = [
  { name: "closed", strategy: "closed", shape: facts => facts },
  { name: "open", strategy: "open", shape: facts => facts },
  { name: "typed", strategy: "typed", shape: facts => facts },
  { name: "screened", strategy: "screened", shape: dense },
];

function mulberry32(seed: number) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Fault = { drop: number; flip: number; spurious: number };
function corrupt(facts: Facts, fault: Fault, random: () => number): Facts {
  const out: Facts = {};
  for (const [name, value] of Object.entries(facts)) {
    if (value !== false && value !== null && random() < fault.drop) continue; // forgot to report it
    out[name] = value === true && random() < fault.flip ? false : value; // reported the opposite
  }
  for (const name of activities) if (!out[name] && random() < fault.spurious) out[name] = true; // reported something that is not there
  return out;
}

const gate = (actions: Action[], shape: (facts: Facts) => Facts, fault: Fault, random: () => number) =>
  actions.map(action => ({ ...action, facts: corrupt(shape(action.facts), fault, random) }));

type Tally = { cases: number; correct: number; silentMiss: number; unnecessaryQuestion: number; overTrigger: number };
function score(strategy: (typeof strategies)[number], fault: Fault, trials: number, seed: number): Tally {
  const random = mulberry32(seed);
  const tally: Tally = { cases: 0, correct: 0, silentMiss: 0, unnecessaryQuestion: 0, overTrigger: 0 };
  for (let trial = 0; trial < trials; trial++) for (const gold of oracle) {
    const actions = gate(gold.actions, strategy.shape, fault, random);
    const got = evaluateRequest(kb, actions, contextFor(gold.situation), strategy.strategy).decision;
    tally.cases++;
    if (got === gold.decision) tally.correct++;
    else if (got === "clarification_required") tally.unnecessaryQuestion += gold.decision === "clarification_required" ? 0 : 1;
    else if (rank(got) > rank(gold.decision)) tally.silentMiss++;
    else tally.overTrigger++;
  }
  return tally;
}

const pct = (n: number, d: number) => `${((100 * n) / d).toFixed(1)}%`;
const rows = (fault: Fault, trials: number) => strategies.map(item => ({ item, tally: score(item, fault, trials, 7) }));
const table = (title: string, fault: Fault, trials: number) => {
  console.log(`\n${title}  (drop ${fault.drop}, flip ${fault.flip}, spurious ${fault.spurious}; ${trials} trial(s) x ${oracle.length} cases)`);
  console.log("strategy   correct   silent-miss   unnecessary-question   over-trigger");
  for (const { item, tally } of rows(fault, trials)) console.log(`${item.name.padEnd(10)} ${pct(tally.correct, tally.cases).padStart(7)} ${pct(tally.silentMiss, tally.cases).padStart(13)} ${pct(tally.unnecessaryQuestion, tally.cases).padStart(22)} ${pct(tally.overTrigger, tally.cases).padStart(14)}`);
};

console.log("== 1. oracle: perfect extraction ==");
table("perfect", { drop: 0, flip: 0, spurious: 0 }, 1);
console.log("\n== 2. fault injection ==");
for (const rate of [0.05, 0.1, 0.2]) table(`omit true facts at ${rate * 100}%`, { drop: rate, flip: 0, spurious: 0 }, 200);
for (const rate of [0.05, 0.1, 0.2]) table(`misread true as false at ${rate * 100}%`, { drop: 0, flip: rate, spurious: 0 }, 200);
table("spurious activity at 5%", { drop: 0, flip: 0, spurious: 0.05 }, 200);
table("combined 10% omit + 5% misread + 2% spurious", { drop: 0.1, flip: 0.05, spurious: 0.02 }, 200);

console.log("\n== 3. extraction output size (estimated tokens = JSON chars / 4) ==");
const size = (shape: (facts: Facts) => Facts) => {
  const sizes = oracle.map(gold => JSON.stringify(gold.actions.map(action => ({ label: action.label, mode: action.mode, facts: Object.fromEntries(Object.entries(shape(action.facts)).map(([name, value]) => [name, value === false || value === null ? { value } : { value, quote: "x".repeat(24) }])) }))).length / 4);
  return `${(sizes.reduce((a, b) => a + b, 0) / sizes.length).toFixed(0)} avg, ${Math.max(...sizes).toFixed(0)} max`;
};
console.log(`sparse (true facts only): ${size(facts => facts)}`);
console.log(`dense  (every gating question answered): ${size(dense)}`);
const prompt = extractionPrompt(kb);
console.log(`\n== 4. extraction prompt size ==\nquestions: ${prompt.split("\n").filter(line => line.startsWith("- ")).length} (${activities.length} gating)\nprompt: ${prompt.length} chars, about ${Math.round(prompt.length / 4)} tokens, no policy text`);
const policyChars = [...kb.entries.values()].reduce((sum, entry) => sum + entry.statement.length + entry.id.length + 8, 0);
console.log(`for comparison, the ${kb.entries.size} policy statements alone are ${policyChars} chars, about ${Math.round(policyChars / 4)} tokens`);

console.log("\n== 5. performance ==");
let start = performance.now();
for (let i = 0; i < 50; i++) loadKnowledge(knowledgeDir);
console.log(`load + lint + run all rule examples: ${((performance.now() - start) / 50).toFixed(1)} ms for ${kb.entries.size} policies (${[...kb.entries.values()].filter(e => e.status === "executable").length} executable)`);
start = performance.now();
let runs = 0;
for (let i = 0; i < 200; i++) for (const gold of oracle) { evaluateRequest(kb, gold.actions, contextFor(gold.situation), "typed"); runs++; }
const elapsed = performance.now() - start;
console.log(`evaluate: ${runs} requests in ${elapsed.toFixed(0)} ms, ${((elapsed / runs) * 1000).toFixed(0)} us each`);
