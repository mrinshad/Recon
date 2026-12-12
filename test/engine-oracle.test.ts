import assert from "node:assert/strict";
import test from "node:test";
import { evaluateRequest } from "../src/engine/evaluate.js";
import { contextFor, dense, northwind } from "../eval/support.js";
import { oracle } from "../eval/oracle.js";

// Oracle: the extractor is perfect, so any miss here is the rules' or the evaluator's fault.
for (const gold of oracle) {
  test(`oracle: ${gold.name}`, () => {
    const result = evaluateRequest(northwind(), gold.actions, contextFor(gold.situation), "typed");
    assert.equal(result.decision, gold.decision);
    if (gold.perAction) assert.deepEqual(result.actions.map(action => action.decision), gold.perAction);
    if (gold.applies) {
      const applied = result.actions.flatMap(action => action.policies.filter(policy => policy.applies === "true" && policy.kind !== "advisory").map(policy => policy.id));
      assert.deepEqual([...new Set(applied)].sort(), [...gold.applies].sort());
    }
    if (gold.guidance) assert.deepEqual(result.actions.flatMap(action => action.guidance.map(item => item.id)), gold.guidance);
  });
}

// The "screened" strategy (dense extraction, omitted answers unknown) must agree with the oracle too.
for (const gold of oracle) {
  test(`oracle, dense extraction: ${gold.name}`, () => {
    const actions = gold.actions.map(action => ({ ...action, facts: dense(action.facts) }));
    assert.equal(evaluateRequest(northwind(), actions, contextFor(gold.situation), "screened").decision, gold.decision);
  });
}
