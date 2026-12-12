import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluateRequest } from "../src/engine/evaluate.js";
import { extractionPrompt, validateExtraction } from "../src/engine/extract.js";
import { loadKnowledge } from "../src/engine/rules.js";
import { act, contextFor, knowledgeDir } from "../eval/support.js";

const fixtures = new URL("../../eval/fixtures/", import.meta.url).pathname;
const review = new URL("../scripts/review-rules.js", import.meta.url).pathname;
const sandbox = (...extra: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "recon-"));
  cpSync(knowledgeDir, dir, { recursive: true });
  for (const name of extra) cpSync(join(fixtures, name), dir, { recursive: true });
  return dir;
};
const edit = (file: string, change: (text: string) => string) => writeFileSync(file, change(readFileSync(file, "utf8")));
const status = (dir: string, id: string) => loadKnowledge(dir).entries.get(id)?.status;
const rulesFile = (dir: string) => join(dir, "northwind", "northwind.rules.json");

test("the shipped catalogue: 36 executable policies, the rest text-only, nothing stale or invalid", () => {
  const kb = loadKnowledge(knowledgeDir);
  const counts = { executable: 0, "text-only": 0, unreviewed: 0, stale: 0, invalid: 0 };
  for (const entry of kb.entries.values()) counts[entry.status]++;
  assert.deepEqual(counts, { executable: 36, "text-only": 11, unreviewed: 0, stale: 0, invalid: 0 });
  assert.deepEqual(kb.problems, []);
});

test("a policy from a domain the evaluator has never seen works with no change to the evaluator", () => {
  const dir = sandbox("expenses");
  const kb = loadKnowledge(dir);
  assert.equal(kb.entries.get("EXPENSE-APPROVAL")?.status, "executable");
  const run = (facts: Record<string, never | boolean | number[]>, grant: string[] = []) =>
    evaluateRequest(kb, [act("expense", facts)], { ...contextFor({ grant }) }, "typed");
  assert.equal(run({ incurs_expense: true, expense_amounts: [800] }).decision, "approval_required");
  assert.equal(run({ incurs_expense: true, expense_amounts: [800] }, ["manager_approval"]).decision, "no_applicable_restriction");
  assert.equal(run({ incurs_expense: true, expense_amounts: [300, 300] }).decision, "no_applicable_restriction");
  assert.equal(run({ incurs_expense: true }).decision, "clarification_required");
  assert.deepEqual(run({ incurs_expense: true, expense_amounts: [10] }).actions[0]!.guidance.map(item => item.id), ["EXPENSE-RECEIPTS"]);
  // The new questions reach the extractor automatically, and the evaluator source never mentions them.
  assert.match(extractionPrompt(kb), /expense_amounts/);
  const source = readdirSync(new URL("../src/engine/", import.meta.url)).map(name => readFileSync(new URL(`../src/engine/${name}`, import.meta.url), "utf8")).join("\n");
  assert.doesNotMatch(source, /expense/i);
});

test("conflicting mandatory requirements are reported, with no precedence invented", () => {
  const dir = sandbox("conflict");
  const kb = loadKnowledge(dir);
  const facts = { works_abroad: true, abroad_periods: [25], on_atlas_assignment: true };
  const result = evaluateRequest(kb, [act("work abroad", facts)], contextFor(), "typed");
  assert.equal(result.decision, "policy_conflict");
  const [conflict] = result.actions[0]!.conflicts;
  assert.deepEqual([conflict?.requiredBy, conflict?.waivedBy, conflict?.requirement], ["INTERNATIONAL-REMOTE-WORK", "TEMP-ASSIGNMENT-WAIVER", "hr_approval"]);
  assert.match(conflict!.note, /does not rank/);
  // No conflict when the waiver does not apply, or when the HR approval already exists.
  assert.equal(evaluateRequest(kb, [act("x", { ...facts, abroad_periods: [45] })], contextFor(), "typed").decision, "approval_required");
  assert.equal(evaluateRequest(kb, [act("x", facts)], contextFor({ grant: ["hr_approval", "infosec_approval"] }), "typed").decision, "no_applicable_restriction");
});

test("editing policy text makes its rule stale, and a stale rule is never executed", () => {
  const dir = sandbox();
  edit(join(dir, "northwind/remote-work.md"), text => text.replace("more than 10 consecutive days", "more than 5 consecutive days"));
  const kb = loadKnowledge(dir);
  assert.equal(kb.entries.get("INTERNATIONAL-REMOTE-WORK")?.status, "stale");
  const result = evaluateRequest(kb, [act("work abroad", { works_abroad: true, abroad_periods: [25] })], contextFor(), "typed");
  assert.equal(result.coverage.stale, 1); // the gap is visible in every result
  assert.notEqual(result.decision, "approval_required"); // and the stale rule did not run
});

test("editing a rule without re-review makes it stale", () => {
  const dir = sandbox();
  edit(rulesFile(dir), text => text.replace("abroad_periods.exists(p, p > 10)", "abroad_periods.exists(p, p > 30)"));
  assert.equal(status(dir, "INTERNATIONAL-REMOTE-WORK"), "stale");
});

test("re-review restamps a changed policy and it becomes executable again", () => {
  const dir = sandbox();
  edit(join(dir, "northwind/remote-work.md"), text => text.replace("more than 10 consecutive days", "more than 5 consecutive days"));
  assert.equal(status(dir, "INTERNATIONAL-REMOTE-WORK"), "stale");
  execFileSync("node", [review, dir, "tester", "INTERNATIONAL-REMOTE-WORK"]);
  assert.equal(status(dir, "INTERNATIONAL-REMOTE-WORK"), "executable");
});

test("a rule with no review stamp is not executed", () => {
  const dir = sandbox();
  edit(rulesFile(dir), text => text.replace(/"reviewed": \{[^}]*\}/g, match => match.replace('"by"', '"x"')) );
  assert.equal(status(dir, "PUBLIC-WIFI"), "invalid"); // malformed stamp
  const unstamped = JSON.parse(readFileSync(rulesFile(dir), "utf8"));
  delete unstamped["PUBLIC-WIFI"].reviewed;
  writeFileSync(rulesFile(dir), JSON.stringify(unstamped));
  assert.equal(status(dir, "PUBLIC-WIFI"), "unreviewed");
});

test("a new policy with no rule is text-only: it can be read, never enforced", () => {
  const dir = sandbox();
  edit(join(dir, "northwind/security.md"), text => `${text}\n\n## PASSWORD-ROTATION\nMandatory. Rotate service passwords every 90 days.\n`);
  const kb = loadKnowledge(dir);
  assert.equal(kb.entries.get("PASSWORD-ROTATION")?.status, "text-only");
  assert.equal(evaluateRequest(kb, [act("x", {})], contextFor(), "typed").coverage["text-only"], 12);
});

test("a broken rule fails alone and the failure says why", () => {
  const cases: [string, string, RegExp][] = [
    ["undeclared fact", "uses_public_wifi && nonexistent_fact", /nonexistent_fact|Unknown/i],
    ["type error", "uses_public_wifi && accesses_internal_systems > 3", /./],
    ["syntax error", "uses_public_wifi &&", /./],
    ["has() hides unknowns", "has(uses_public_wifi)", /has\(\)/],
    ["non-boolean", "accesses_internal_systems ? 1 : 2", /boolean|bool/],
  ];
  for (const [label, expression, expected] of cases) {
    const dir = sandbox();
    const rules = JSON.parse(readFileSync(rulesFile(dir), "utf8"));
    rules["PUBLIC-WIFI"].applies = expression;
    writeFileSync(rulesFile(dir), JSON.stringify(rules));
    execFileSync("node", [review, dir, "tester", "PUBLIC-WIFI"]); // reviewed, so only the lint can stop it
    const kb = loadKnowledge(dir);
    assert.equal(kb.entries.get("PUBLIC-WIFI")?.status, "invalid", label);
    assert.match(kb.entries.get("PUBLIC-WIFI")!.reasons.join(" "), expected, label);
    assert.equal(kb.entries.get("DATA-SHARING")?.status, "executable", `${label}: other policies unaffected`);
  }
});

test("a rule whose own examples fail is rejected", () => {
  const dir = sandbox();
  const rules = JSON.parse(readFileSync(rulesFile(dir), "utf8"));
  rules["PUBLIC-WIFI"].examples[0].expect.applies = false;
  writeFileSync(rulesFile(dir), JSON.stringify(rules));
  execFileSync("node", [review, dir, "tester", "PUBLIC-WIFI"]);
  assert.equal(status(dir, "PUBLIC-WIFI"), "invalid");
});

test("rules that contradict their policy text or the exception rules are rejected", () => {
  const mutate = (id: string, change: (rule: any) => void) => {
    const dir = sandbox();
    const rules = JSON.parse(readFileSync(rulesFile(dir), "utf8"));
    change(rules[id]);
    writeFileSync(rulesFile(dir), JSON.stringify(rules));
    execFileSync("node", [review, dir, "tester", id]);
    return loadKnowledge(dir).entries.get(id)!;
  };
  assert.match(mutate("PUBLIC-WIFI", rule => { rule.kind = "advisory"; }).reasons.join(" "), /text says mandatory/);
  assert.match(mutate("INCIDENT-FRIDAY-EXCEPTION", rule => { delete rule.exceptionTo; }).reasons.join(" "), /must name/);
  assert.match(mutate("INCIDENT-FRIDAY-EXCEPTION", rule => { rule.waives = ["backup"]; }).reasons.join(" "), /not a requirement of/);
  assert.match(mutate("INCIDENT-FRIDAY-EXCEPTION", rule => { rule.exceptionTo = ["NO-SUCH-POLICY"]; }).reasons.join(" "), /no such policy/);
  assert.match(mutate("ROLLBACK-PRACTICE", rule => { rule.obligations = ["x"]; }).reasons.join(" "), /advisory/);
  assert.match(mutate("DATA-SHARING", rule => { rule.facts.transfers_customer_data.type = "int"; }).reasons.join(" "), /./);
});

test("a rule that fails at run time is an evaluation error, never permission", () => {
  const dir = sandbox();
  const rules = JSON.parse(readFileSync(rulesFile(dir), "utf8"));
  rules["PUBLIC-WIFI"].facts.accesses_internal_systems.type = "bool"; // unchanged
  rules["AI-SECRET-EXPOSURE"].facts.secret_count = { type: "int", source: "request", ask: "How many secrets?" };
  rules["AI-SECRET-EXPOSURE"].applies = "submits_secret_to_ai && 100 / secret_count > 5";
  rules["AI-SECRET-EXPOSURE"].examples = [{ name: "ten secrets", facts: { submits_secret_to_ai: true, secret_count: 10 }, expect: { applies: true } }];
  writeFileSync(rulesFile(dir), JSON.stringify(rules));
  execFileSync("node", [review, dir, "tester", "AI-SECRET-EXPOSURE"]);
  const kb = loadKnowledge(dir);
  assert.equal(kb.entries.get("AI-SECRET-EXPOSURE")?.status, "executable");
  const result = evaluateRequest(kb, [act("paste", { submits_secret_to_ai: true, secret_count: 0 })], contextFor(), "typed");
  assert.equal(result.decision, "evaluation_error");
  assert.match(result.actions[0]!.policies.find(policy => policy.id === "AI-SECRET-EXPOSURE")!.error ?? "", /division by zero/);
});

test("if a policy that owns a shared fact goes stale, the policies that use it stop being executable", () => {
  const dir = sandbox();
  edit(join(dir, "northwind/release.md"), text => text.replace("before releasing on Friday.", "before releasing on Friday, including hotfixes."));
  const kb = loadKnowledge(dir);
  assert.equal(kb.entries.get("FRIDAY-SIGNOFF")?.status, "stale");
  for (const id of ["INCIDENT-RELEASE", "SECURITY-REVIEW", "MIGRATION-BACKUP"]) assert.equal(kb.entries.get(id)?.status, "invalid", id);
  assert.equal(kb.entries.get("PUBLIC-WIFI")?.status, "executable");
});

test("extraction cannot supply trusted facts, fabricate quotes or use wrong types", () => {
  const kb = loadKnowledge(knowledgeDir);
  const request = "Please release build 42 on Friday. The on-call said it's fine.";
  const fact = (name: string, value: string | null, quote: string | null = null) => ({ fact: name, value, quote });
  const output = { actions: [{ label: "release", mode: "perform", topics: [], facts: [
    fact("releasing", "true", "release build 42"),
    fact("on_call_signoff", "true", "on-call"), // trusted: must be rejected
    fact("on_call_claimed", "true", "The on-call said it's fine"),
    fact("changes_auth", "true", "rotating the auth keys"), // not in the request
    fact("destructive_migration", "false"),
    fact("made_up_fact", "true", "release"),
  ] }] };
  const { actions, issues } = validateExtraction(kb, request, output);
  assert.deepEqual(actions[0]!.facts, { releasing: true, on_call_claimed: true, changes_auth: null, destructive_migration: false });
  assert.equal(issues.length, 3);
  const result = evaluateRequest(kb, actions, contextFor({ day: "fri" }), "typed");
  assert.equal(result.decision, "approval_required"); // the claim is recorded but does not satisfy the requirement
  const unreadable = validateExtraction(kb, request, { actions: [{ label: "x", mode: "perform", topics: [], facts: [fact("uses_public_wifi", "maybe", "wifi")] }] });
  assert.deepEqual(unreadable.actions[0]!.facts, { uses_public_wifi: null });
  const wifi = evaluateRequest(kb, [act("x", { uses_public_wifi: "yes" as never, accesses_internal_systems: true })], contextFor(), "typed");
  assert.match(wifi.actions[0]!.notes.join(" "), /wrong type/);
  assert.equal(wifi.decision, "clarification_required"); // unknown, not crash and not permission
  assert.deepEqual(validateExtraction(kb, request, { actions: [] }).actions, []);
  assert.match(validateExtraction(kb, request, "not json").issues[0] ?? "", /malformed/);
});
