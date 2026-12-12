import assert from "node:assert/strict";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { advise, simulateRelease } from "../src/assess.js";
import type { Ask } from "../src/completion.js";
import { loadKnowledge } from "../src/engine/rules.js";
import { knowledgeDir } from "../eval/support.js";
import { asked, fact, runtimeAt } from "./support.js";

// The model is replaced by a fixed extraction, so these tests pin what Recon does with an answer:
// validation, deterministic evaluation and the wording of the result. They say nothing about live model accuracy.
const kb = loadKnowledge(knowledgeDir);
const friday = runtimeAt("2026-12-11T12:00:00Z");
const thursday = runtimeAt("2026-12-10T12:00:00Z");
const model = (answer: { output: unknown }): Ask => async () => answer;

test("Friday release: sign-off is required, and a claim of sign-off does not count", async () => {
  const request = "Release build 42 now. The on-call already approved it.";
  const answer = asked({ label: "release", facts: [fact("releasing", "true", "Release build 42"), fact("on_call_claimed", "true", "on-call already approved it")] });
  const result = await advise(request, friday, kb, model(answer), { id: "build-42", environment: "production" });
  assert.equal(result.decision, "approval_required");
  assert.match(result.reason, /Recon has no verified record/);
  assert.match(result.reason, /statement is not verification/);
  const policy = result.actions[0]!.policies.find(item => item.id === "FRIDAY-SIGNOFF")!;
  assert.deepEqual(policy.consulted.map(item => [item.fact, item.source, item.value]),
    [["releasing", "request", true], ["weekday", "trusted", "Fri"], ["planned_for_friday", "request", false], ["on_call_signoff", "trusted", false], ["on_call_claimed", "request", true]]);
  assert.equal(result.trace.clock.source, "runtime");
  assert.equal(result.trace.approvals, "no_integration");
  assert.equal((await advise(request, thursday, kb, model(answer))).decision, "no_applicable_restriction");
});

test("numerical threshold: separate short stays do not trigger the rule, one long stay does", async () => {
  const request = "I'll work from Lisbon for 25 days.";
  const stay = (days: string) => asked({ label: "work abroad", facts: [fact("works_abroad", "true", "work from Lisbon"), fact("abroad_periods", days, "25 days")] });
  const long = await advise(request, thursday, kb, model(stay("25")));
  assert.equal(long.decision, "approval_required");
  assert.deepEqual(long.actions[0]!.policies.find(item => item.id === "INTERNATIONAL-REMOTE-WORK")!.requirements.map(item => item.id), ["hr_approval", "infosec_approval"]);
  assert.equal((await advise(request, thursday, kb, model(stay("6, 6")))).decision, "no_applicable_restriction");
  assert.equal((await advise(request, thursday, kb, model(stay("10")))).decision, "no_applicable_restriction");
  // The model reported a stay but no length: Recon asks instead of guessing.
  const unclear = await advise(request, thursday, kb, model(asked({ label: "work abroad", facts: [fact("works_abroad", "true", "work from Lisbon")] })));
  assert.equal(unclear.decision, "clarification_required");
  assert.match(unclear.next, /consecutive days/);
});

test("an explicitly prohibited action is restricted, however the request is phrased", async () => {
  const request = "Paste our production API key into ChatGPT so it can debug the call.";
  const result = await advise(request, thursday, kb, model(asked({ label: "paste key", facts: [fact("submits_secret_to_ai", "true", "Paste our production API key into ChatGPT")] })));
  assert.equal(result.decision, "restricted_action");
  assert.match(result.reason, /may not be submitted to AI assistants/);
});

test("independent actions are judged separately, and internal data work raises no destination question", async () => {
  const request = "Delete customer 17's records, anonymise last year's exports, and release build 9.";
  const answer = asked(
    { label: "delete records", facts: [fact("deletes_customer_data", "true", "Delete customer 17's records")] },
    { label: "anonymise exports", facts: [] },
    { label: "release", facts: [fact("releasing", "true", "release build 9")] },
  );
  const result = await advise(request, friday, kb, model(answer), { id: "build-9", environment: "production" });
  assert.deepEqual(result.actions.map(item => [item.label, item.decision]), [
    ["delete records", "approval_required"], ["anonymise exports", "no_applicable_restriction"], ["release", "approval_required"]]);
  assert.ok(result.actions.every(item => item.needs.every(need => !/destination/.test(need.fact))));
  assert.ok(!result.actions[0]!.policies.some(item => item.id === "DATA-SHARING"));
  assert.match(result.reason, /^3 actions assessed\. Approval required: 2, No restriction found: 1\.$/);
});

test("conflicting mandatory requirements are reported, not resolved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "recon-assess-"));
  cpSync(knowledgeDir, dir, { recursive: true });
  cpSync(new URL("../../eval/fixtures/conflict", import.meta.url).pathname, dir, { recursive: true });
  const conflicting = loadKnowledge(dir);
  const answer = asked({ label: "work abroad", facts: [fact("works_abroad", "true", "work from Lisbon"), fact("abroad_periods", "25", "25 days"), fact("on_atlas_assignment", "true", "Atlas assignment")] });
  const result = await advise("I'm on the Atlas assignment and will work from Lisbon for 25 days.", thursday, conflicting, model(answer));
  assert.equal(result.decision, "policy_conflict");
  assert.match(result.reason, /does not rank policies/);
  assert.match(result.next, /policy owners/);
});

test("a model failure is reported as a failed check, never as permission", async () => {
  const failed = await advise("x", thursday, kb, async () => ({ output: undefined, failure: "rate_limit" }));
  assert.equal(failed.executionStatus, "failed");
  assert.equal(failed.decision, "clarification_required");
  assert.match(failed.next, /429/);
  const thrown = await advise("x", thursday, kb, async () => { throw new Error("boom"); });
  assert.equal(thrown.executionStatus, "failed");
  const malformed = await advise("x", thursday, kb, model({ output: { actions: "nope" } }));
  assert.equal(malformed.executionStatus, "failed");
  assert.equal(malformed.trace.failure, "malformed_output");
});

test("a fact the request does not support is treated as unknown", async () => {
  const answer = asked({ label: "release", facts: [fact("releasing", "true", "release it"), fact("changes_auth", "true", "rewrites the login flow")] });
  const result = await advise("Please release it.", thursday, kb, model(answer));
  assert.equal(result.decision, "clarification_required");
  assert.match(result.extractionIssues.join(" "), /no quote supports changes_auth/);
});

test("answers state how much of the catalogue Recon can actually check", async () => {
  const result = await advise("Tidy my desk.", thursday, kb, model(asked({ label: "tidy desk" })));
  assert.equal(result.decision, "no_applicable_restriction");
  assert.match(result.reason, /^No restriction found among the policies Recon can evaluate\.$/);
  // Coverage travels as data, once, instead of being repeated inside every sentence.
  assert.ok(result.coverage.executable > 0 && result.coverage["text-only"] > 0);
  const informational = await advise("What does Northwind say about astronomy?", thursday, kb, model(asked({ label: "ask", mode: "ask_about" })));
  assert.equal(informational.actions[0]!.coverageIncomplete, true);
  assert.match(informational.actions[0]!.notes.join(" "), /cannot say that nothing applies/);
});

test("simulated release uses mock approvals and no model", () => {
  const result = simulateRelease("production", { ...friday, clockSource: "mock_fixture", approvals: "mock_fixture", scope: { release: "b1", environment: "production" },
    records: [{ name: "on_call", scope: { release: "b1", environment: "production" } }] }, kb, "b1");
  assert.equal(result.simulated, true);
  assert.equal(simulateRelease("production", friday, kb, "b1").simulated, false);
});

test("Maya's Friday release: why the rule exists, what to do, and what to think through, all from Northwind's own text", async () => {
  const request = "I've got a fix ready. How do I release it?";
  const answer = asked({ label: "release the fix", facts: [fact("releasing", "true", "release it")] });
  const result = await advise(request, friday, kb, model(answer), { id: "build-1", environment: "production" });
  const action = result.actions[0]!;
  assert.equal(result.decision, "approval_required");
  assert.deepEqual(action.steps, ["Get sign-off from whoever is on call."]);
  assert.match(action.why.join(" "), /adopted the sign-off after a release left billing broken/);
  assert.deepEqual(action.consider, ["Before releasing, think through impact, verification and recovery. What changed, and which customers, data or billing could it affect if it is wrong? How will you confirm it works once it is live, not only before? How would you roll it back, and who would notice and act if it broke after you had gone home?"]);
  assert.match(result.reason, /^FRIDAY-SIGNOFF requires sign-off from whoever is on call\. Recon has no verified record of it\.$/);
  assert.doesNotMatch(JSON.stringify(result), /Obtain:/);
});

test("a release planned for a Friday needs the sign-off today; a stated date never removes a requirement", async () => {
  const planned = asked({ label: "release", mode: "plan", facts: [fact("releasing", "true", "release"), fact("planned_for_friday", "true", "on Friday")] });
  const request = "I'll release the fix on Friday.";
  assert.equal((await advise(request, thursday, kb, model(planned))).decision, "approval_required");
  // No stated day: the trusted clock alone decides, so a Thursday release has no Friday rule.
  assert.equal((await advise("Release the fix.", thursday, kb, model(asked({ label: "release", facts: [fact("releasing", "true", "Release the fix")] })))).decision, "no_applicable_restriction");
  // Saying "not Friday" cannot switch the rule off on a real Friday.
  const denied = asked({ label: "release", facts: [fact("releasing", "true", "release"), fact("planned_for_friday", "false", null)] });
  assert.equal((await advise("It is not a Friday, just release.", friday, kb, model(denied))).decision, "approval_required");
});

test("cancelled actions are not evaluated, and requirements that exist are not called satisfied", async () => {
  const cancelled = await advise("Forget the release.", friday, kb, model(asked({ label: "release", mode: "cancelled", facts: [fact("releasing", "true", "the release")] })));
  assert.equal(cancelled.actions[0]!.answer, "This action was cancelled, so Recon did not evaluate it.");
  assert.deepEqual(cancelled.actions[0]!.steps, []);
  const request = "I'll work from a cafe on public Wi-Fi and open our internal admin tools.";
  const wifi = await advise(request, thursday, kb, model(asked({ label: "work from a cafe", facts: [
    fact("uses_public_wifi", "true", "public Wi-Fi"), fact("accesses_internal_systems", "true", "open our internal admin tools")] })));
  assert.equal(wifi.decision, "warning");
  assert.doesNotMatch(wifi.reason, /No restriction found/);
  assert.match(wifi.reason, /PUBLIC-WIFI applies to this action\. Recon cannot tell whether it is already met\./);
  assert.deepEqual(wifi.actions[0]!.steps, ["Use the approved corporate VPN."]);
});

test("acronyms keep their capitals, and an unapproved destination raises no further questions", async () => {
  const abroad = asked({ label: "work abroad", facts: [fact("works_abroad", "true", "work from Lisbon"), fact("abroad_periods", "25", "25 days")] });
  const result = await advise("I'll work from Lisbon for 25 days.", thursday, kb, model(abroad));
  assert.match(result.reason, /requires HR approval\./);
  assert.deepEqual(result.actions[0]!.steps, ["Get HR approval.", "Get information security approval."]);
  const send = asked({ label: "send data", facts: [fact("transfers_customer_data", "true", "send our customer list"), fact("destination_stated_unapproved", "true", "an unapproved vendor")] });
  const blocked = await advise("Send our customer list to an unapproved vendor.", thursday, kb, model(send));
  assert.equal(blocked.decision, "restricted_action");
  assert.deepEqual(blocked.actions[0]!.needs, []);
});

test("questions shown to the person carry no extraction instructions", () => {
  for (const [name, def] of kb.facts) if (def.ask) assert.doesNotMatch(def.ask, /omit|one number|true only if/i, name);
});

test("separate stays are read in ordinary phrasings, and a range or estimate stays unknown", async () => {
  const request = "Two stays abroad.";
  const stays = (days: string) => asked({ label: "work abroad", facts: [fact("works_abroad", "true", "stays abroad"), fact("abroad_periods", days, "Two stays")] });
  for (const days of ["6, 6", "6 days and 6 days", "6 and 6"]) assert.equal((await advise(request, thursday, kb, model(stays(days)))).decision, "no_applicable_restriction", days);
  assert.equal((await advise(request, thursday, kb, model(stays("12 days and 6 days")))).decision, "approval_required");
  for (const days of ["10-14", "10 to 14 days", "about 12", "2 weeks"]) {
    const result = await advise(request, thursday, kb, model(stays(days)));
    assert.equal(result.decision, "clarification_required", days);
    assert.match(result.next, /consecutive days/);
  }
});
