import assert from "node:assert/strict";
import test from "node:test";
import { evalCondition, lintCondition, makeEnv, toCel } from "../src/engine/cel.js";

// These tests pin the CEL library behaviour that the policy engine depends on.
// If an upgrade changes any of it, the failure should be here, not in a decision.
const env = makeEnv([
  ["works_abroad", "bool"], ["abroad_days", "int"], ["periods", "list<int>"], ["weekday", "string"], ["flag", "bool"],
]);
const run = (expression: string, bindings: Record<string, unknown>) => evalCondition(env, expression, bindings);

test("missing facts are unknown and name the missing fact", () => {
  assert.deepEqual(run("works_abroad && abroad_days > 10", { works_abroad: true }), { state: "unknown", missing: ["abroad_days"] });
});

test("short-circuiting gives three-valued logic in both operand orders", () => {
  assert.equal(run("works_abroad && abroad_days > 10", { works_abroad: false }).state, "false");
  assert.equal(run("abroad_days > 10 && works_abroad", { works_abroad: false }).state, "false");
  assert.equal(run("works_abroad || abroad_days > 10", { works_abroad: true }).state, "true");
  assert.equal(run("abroad_days > 10 || works_abroad", { works_abroad: true }).state, "true");
  assert.equal(run("works_abroad || flag", { works_abroad: false }).state, "unknown");
  assert.equal(run("!flag", {}).state, "unknown");
});

test("numeric comparison, list macros and strings behave as policies need", () => {
  assert.equal(run("abroad_days > 10", { abroad_days: toCel("int", 25) }).state, "true");
  assert.equal(run("abroad_days > 10", { abroad_days: toCel("int", 10) }).state, "false");
  assert.equal(run("periods.exists(p, p > 10)", { periods: toCel("list<int>", [6, 14]) }).state, "true");
  assert.equal(run("periods.exists(p, p > 10)", { periods: toCel("list<int>", [6, 6]) }).state, "false");
  assert.equal(run("weekday == 'Fri'", { weekday: "Fri" }).state, "true");
  assert.equal(run("periods.exists(p, p > 10)", { periods: toCel("list<int>", []) }).state, "false");
});

test("evaluator failures are errors, never unknown or permission", () => {
  assert.equal(run("abroad_days > 10", { abroad_days: 25 }).state, "error"); // JS number is not an int
  assert.equal(run("abroad_days > 10", { abroad_days: "25" }).state, "error"); // wrong type
  assert.equal(run("abroad_days + 1", { abroad_days: 1n }).state, "error"); // non-boolean result
  assert.equal(run("1 / 0 > 1", {}).state, "error");
  assert.equal(run("works_abroad &&", {}).state, "error"); // parse error surfaced as error, not thrown
});

test("lint rejects what would fail or mislead at runtime", () => {
  assert.equal(lintCondition(env, "works_abroad && abroad_days > 10"), null);
  assert.match(lintCondition(env, "undeclared_fact") ?? "", /./);
  assert.match(lintCondition(env, "abroad_days > 'a'") ?? "", /./);
  assert.match(lintCondition(env, "works_abroad &&") ?? "", /./);
  assert.match(lintCondition(env, "abroad_days + 1") ?? "", /boolean/);
  assert.match(lintCondition(env, "periods.exists(p, p > 'x')") ?? "", /./);
  assert.match(lintCondition(env, "has(flag)") ?? "", /has\(\)/);
});
