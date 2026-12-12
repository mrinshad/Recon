import { z } from "zod";
import { decisions } from "./engine/decisions.js";

export { decisions };
const milliseconds = z.number().nonnegative();
const three = z.enum(["true", "false", "unknown", "error"]);
const factValue = z.union([z.boolean(), z.number(), z.string(), z.array(z.number())]);
const evidence = z.object({ id: z.string(), path: z.string(), statement: z.string() });

const policy = evidence.extend({
  kind: z.enum(["mandatory", "advisory", "exception"]),
  applies: three,
  error: z.string().optional(),
  exception: z.enum(["in_force", "available_unverified"]).optional(),
  requirements: z.array(z.object({
    id: z.string(), label: z.string(), todo: z.string().optional(), state: z.enum(["verified", "missing", "waived", "unknown", "error"]),
    claimedOnly: z.boolean().optional(), waivedBy: z.string().optional(),
  })),
  prohibitions: z.array(z.object({ label: z.string(), state: three })),
  obligations: z.array(z.string()),
  // The facts the decision rests on. "request" facts are what the person said; "trusted" facts were checked by Recon.
  consulted: z.array(z.object({
    fact: z.string(), value: z.union([factValue, z.literal("unknown")]), source: z.enum(["request", "trusted"]),
    quote: z.string().nullable().optional(), grounded: z.boolean().optional(),
  })),
});

const actionResult = z.object({
  label: z.string(),
  mode: z.enum(["perform", "plan", "hypothetical", "ask_about", "cancelled"]),
  decision: z.enum(decisions),
  answer: z.string(),
  next: z.string(),
  // The same content as `answer` and `next`, as lists: what to do, why the policy exists (its own words), and what to think through.
  steps: z.array(z.string()),
  why: z.array(z.string()),
  consider: z.array(z.string()),
  policies: z.array(policy),
  conflicts: z.array(z.object({ requirement: z.string(), requiredBy: z.string(), waivedBy: z.string(), note: z.string() })),
  needs: z.array(z.object({ fact: z.string(), source: z.enum(["request", "trusted"]), ask: z.string(), policies: z.array(z.string()) })),
  guidance: z.array(evidence),
  notes: z.array(z.string()),
  topicPolicies: z.array(evidence.extend({ executable: z.boolean(), applies: three.optional() })).optional(),
  coverageIncomplete: z.boolean().optional(),
});

const trace = z.looseObject({
  clock: z.object({ at: z.string(), timeZone: z.string(), weekday: z.string(), source: z.enum(["runtime", "mock_fixture"]) }),
  approvals: z.enum(["no_integration", "mock_fixture"]),
  durationMs: milliseconds.optional(),
  stages: z.array(z.object({ name: z.string(), status: z.string(), durationMs: milliseconds.optional() })),
  model: z.string().optional(),
  failure: z.string().optional(),
  usage: z.object({
    input: z.number().int().nonnegative(), output: z.number().int().nonnegative(),
    cacheReadInput: z.number().int().nonnegative(), cacheWriteInput: z.number().int().nonnegative(),
  }).optional(),
});

export const decisionSchema = z.object({
  decision: z.enum(decisions),
  executionStatus: z.enum(["failed", "completed"]),
  reason: z.string(),
  next: z.string(),
  actions: z.array(actionResult),
  // How much of the policy catalogue Recon can actually evaluate. Text-only policies are never checked.
  coverage: z.object({ executable: z.number(), "text-only": z.number(), unreviewed: z.number(), stale: z.number(), invalid: z.number() }),
  extractionIssues: z.array(z.string()),
  trace,
});
export const simulationSchema = decisionSchema.extend({
  mode: z.literal("simulation"), environment: z.enum(["production", "staging"]), simulated: z.boolean(),
});
export type DecisionResult = z.infer<typeof decisionSchema>;
export type SimulationResult = z.infer<typeof simulationSchema>;
export type ActionResultView = z.infer<typeof actionResult>;

export const progressStage = z.enum(["connecting", "interpreting", "checking_policies"]);
export type ProgressStage = z.infer<typeof progressStage>;
export const adviceEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("progress"), stage: progressStage }),
  z.object({ type: z.literal("result"), result: decisionSchema }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
