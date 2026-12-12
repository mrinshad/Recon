// Runs a small set of natural-language requests through the real path: HTTP -> MCP -> model -> rule engine.
// Costs real API calls. One call per case, no retries, and it stops at the first provider failure.
//   RECON_LIVE_CALL_BUDGET=12 node dist/eval/live.js [--provider gemini] [--only "case name"] [--except "case name"] [--out file.json]
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeContext } from "../src/assess.js";
import { loadKnowledge } from "../src/engine/rules.js";
import { createPlayground } from "../src/playground.js";
import { ask, providerOptions } from "../src/providers.js";
import { createServer, knowledgeDir, type AskModel } from "../src/server.js";
import { providerSchema } from "../src/provider-options.js";
import { requireLiveBudget } from "./live-budget.js";

type Case = { name: string; request: string; expect: string; policies: string[]; absent?: string[]; day?: "friday"; conflict?: boolean };
const cases = JSON.parse(readFileSync(new URL("../../eval/live-cases.json", import.meta.url), "utf8")) as Case[];
const flag = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : undefined; };
const provider = providerSchema.parse(flag("provider") ?? "gemini");
const keys = { codex: "", openai: "OPENAI_API_KEY", gemini: "GEMINI_API_KEY", anthropic: "ANTHROPIC_API_KEY", compatible: "RECON_COMPATIBLE_API_KEY" } as const;
const selected = cases.filter(item => (!flag("only") || item.name === flag("only")) && item.name !== flag("except"));
requireLiveBudget(selected.length, keys[provider]);

const conflictDir = mkdtempSync(join(tmpdir(), "recon-live-"));
cpSync(knowledgeDir, conflictDir, { recursive: true });
cpSync(new URL("../../eval/fixtures/conflict", import.meta.url).pathname, conflictDir, { recursive: true });
const askModel = ask as AskModel;
const servers = {
  normal: createPlayground({ askModel }),
  conflict: createPlayground({ createMcp: () => createServer(runtimeContext, askModel, { allowFixtures: true, kb: loadKnowledge(conflictDir) }) }),
};
const bases = Object.fromEntries(await Promise.all(Object.entries(servers).map(async ([name, server]) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return [name, `http://127.0.0.1:${(server.address() as { port: number }).port}`];
})));

const rows: object[] = [];
let used = 0;
try {
  for (const item of selected) {
    const scenario = item.day ? { mode: "simulation", day: "friday", environment: "production", approval: "missing" } : { mode: "live", environment: "production" };
    used++;
    const response = await fetch(`${bases[item.conflict ? "conflict" : "normal"]}/api/decision`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request: item.request, scenario, provider }),
    });
    const result = await response.json() as { decision?: string; executionStatus?: string; actions?: { label: string; decision: string; policies: { id: string; applies: string; kind: string; consulted: { fact: string; source: string; value: unknown }[] }[] }[]; trace?: { durationMs?: number; model?: string; failure?: string; usage?: { input: number; output: number } }; extractionIssues?: string[]; error?: string };
    const policies = [...new Set((result.actions ?? []).flatMap(action => action.policies.filter(policy => policy.applies === "true" && policy.kind !== "advisory").map(policy => policy.id)))];
    const row = {
      name: item.name, request: item.request, scenario: item.day ? "mock Friday, no approvals" : "server clock",
      expected: item.expect, decision: result.decision ?? `error: ${result.error}`,
      decisionMatches: result.decision === item.expect,
      policies, missingExpected: item.policies.filter(id => !policies.includes(id)), unexpected: (item.absent ?? []).filter(id => policies.includes(id)),
      perAction: (result.actions ?? []).map(action => [action.label, action.decision]),
      facts: (result.actions ?? []).map(action => Object.fromEntries(action.policies.flatMap(policy => policy.consulted).filter(item => item.source === "request" && item.value !== "unknown").map(item => [item.fact, item.value]))),
      durationMs: result.trace?.durationMs, model: result.trace?.model, usage: result.trace?.usage, failure: result.trace?.failure, failureDetail: (result.trace as { failureDetail?: string } | undefined)?.failureDetail, extractionIssues: result.extractionIssues,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
    if (result.executionStatus === "failed") { console.error(`Stopping: ${result.trace?.failure ?? "the check failed"}. ${used} call(s) used.`); break; }
  }
} finally {
  await Promise.all(Object.values(servers).map(server => new Promise(resolve => server.close(resolve))));
}
const out = flag("out");
if (out) writeFileSync(out, `${JSON.stringify({ provider, providerConfig: providerOptions().options.find(option => option.id === provider)?.model, callsUsed: used, rows }, null, 1)}\n`);
console.log(`\n${used} call(s) used. Decisions as expected: ${rows.filter(row => (row as { decisionMatches: boolean }).decisionMatches).length}/${rows.length}.`);
