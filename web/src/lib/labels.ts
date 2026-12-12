import { decisionLabels } from "../../../src/engine/decisions";
export const labels: Record<string, string> = {
  ...decisionLabels,
  missing: "Required",
  satisfied: "Verified",
  unknown: "Unknown",
  error: "Could not evaluate",
  waived: "Waived",
  extraction: "Reading the request",
  policy_evaluation: "Policy evaluation",
  missing_credentials: "Provider credentials or settings are missing",
  unexpected_tool_activity: "Codex activity rejected",
  missing_codex: "Codex CLI was not found",
  invalid_credentials: "API credentials rejected",
  model_unavailable: "Model unavailable",
  rate_limit: "API rate limit reached",
  billing_error: "API billing or quota limit reached",
  timeout: "Model timed out",
  output_limit: "Policy check incomplete",
  malformed_output: "Invalid model response",
  model_failure: "The model request failed",
  provider_failure: "The model provider could not complete the request",
};
export const label = (value: string) => labels[value] ?? value.replaceAll("_", " ");
export const number = new Intl.NumberFormat("en");

