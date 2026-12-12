import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evaluateRequest } from "../src/engine/evaluate.js";
import { contextFor, northwind, type Situation } from "../eval/support.js";
import { act } from "../eval/support.js";

// Deterministic release scenarios written as (intent, attributes, context). Each is translated to the facts a perfect
// extractor would report, then evaluated by the rules. They cover the Friday rule, scoped approvals, exceptions and data sharing.
type Case = [string, string, Record<string, boolean | null>, Record<string, unknown>, string, string];
const cases = JSON.parse(readFileSync(new URL("../../eval/scenarios.json", import.meta.url), "utf8")) as Case[];
const notComparable = new Set(["ambiguous operation", "provider failure", "malformed response", "policy changed", "policy invalid"]);
const grants = { on_call: "on_call", security: "security_review", backup: "backup", incident: "incident_commander" } as const;

export function translate([, intent, attributes, context]: Case) {
  const facts: Record<string, boolean | string | null> = {
    releasing: intent === "release",
    ...(attributes.auth !== undefined ? { changes_auth: attributes.auth } : {}),
    ...(attributes.destructive !== undefined ? { destructive_migration: attributes.destructive } : {}),
    ...(attributes.emergency !== undefined ? { emergency: attributes.emergency } : {}),
    ...(attributes.rollback !== undefined ? { rolls_back: attributes.rollback } : {}),
    ...(attributes.customerData !== undefined ? { transfers_customer_data: attributes.customerData } : {}),
  };
  if (context.destination === "approved") facts.destination = "Acme Analytics";
  if (context.destination === "unapproved") facts.destination = "ShadyCorp";
  if (context.claims) Object.assign(facts, { on_call_claimed: true, incident_claimed: true, security_review_claimed: true, backup_claimed: true });
  const verified = ((context.verified ?? []) as (keyof typeof grants)[]).map(name => grants[name]);
  const situation: Situation = { day: context.day === "thu" ? "thu" : "fri", ...(context.mismatch ? { otherBuild: ["on_call"] } : { grant: verified }) };
  return { facts, situation };
}

for (const entry of cases.filter(item => !notComparable.has(item[0]))) {
  test(`scenario: ${entry[0]}`, () => {
    const { facts, situation } = translate(entry);
    const result = evaluateRequest(northwind(), [act(entry[0], facts)], contextFor(situation), "typed");
    assert.equal(result.decision, entry[4]);
    // The scenario file lists the policies a decision rests on, including one whose applicability is uncertain (reported
    // here as unknown). It does not list the incident exception or the release-readiness recommendation, which came later,
    // so those entries are left out of the comparison.
    const action = result.actions[0]!;
    const ids = [...action.policies.filter(policy => policy.applies !== "false").map(policy => policy.id), ...action.guidance.map(item => item.id)]
      .filter(id => id !== "INCIDENT-FRIDAY-EXCEPTION" && id !== "RELEASE-READINESS");
    assert.deepEqual([...new Set(ids)].sort(), entry[5].split(" ").filter(Boolean).sort());
  });
}
