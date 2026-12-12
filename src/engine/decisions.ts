// Highest first. An evaluator error outranks every permissive outcome, so it can never read as "fine".
export const decisions = ["restricted_action", "evaluation_error", "policy_conflict", "approval_required", "clarification_required",
  "warning", "informational", "no_applicable_restriction"] as const;
export type Decision = typeof decisions[number];
// The wording for each decision, shared by the result text and the Playground.
export const decisionLabels: Record<Decision, string> = {
  restricted_action: "Action not allowed", evaluation_error: "Evaluation error", policy_conflict: "Policy conflict",
  approval_required: "Approval required", clarification_required: "Clarification required", warning: "Policy requirements apply",
  informational: "Policy information", no_applicable_restriction: "No restriction found",
};
