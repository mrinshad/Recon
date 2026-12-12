import type { ZodType } from "zod";

export type Usage = { input: number; output: number; cacheReadInput: number; cacheWriteInput: number };
export type ModelFailure = "timeout" | "provider_failure" | "malformed_output" | "unexpected_tool_activity" | "model_failure" | "missing_credentials" | "invalid_credentials" | "model_unavailable" | "rate_limit" | "billing_error" | "missing_codex" | "output_limit";
export type ModelTiming = { promptBytes: number; schemaBytes: number; processMs: number; startupMs?: number; turnMs?: number };
export type Completion = { output: unknown; usage?: Usage; model?: string; failure?: ModelFailure; detail?: string; timing?: ModelTiming };
// One model call: a system prompt, the user's request, and the schema the answer must follow.
export type Ask = (system: string, request: string, schema: ZodType) => Promise<Completion>;
