import OpenAI from "openai";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import type { Completion, ModelFailure } from "./completion.js";

export const defaultModel = "gpt-4.1-mini-2025-04-14";
export const modelName = () => process.env.RECON_MODEL || defaultModel;
export function failureFor(error: unknown): ModelFailure {
  if (error instanceof OpenAI.APIConnectionTimeoutError) return "timeout";
  if (error instanceof OpenAI.APIError) {
    if (error.status === 401 || error.status === 403) return "invalid_credentials";
    if (error.status === 404 || error.code === "model_not_found") return "model_unavailable";
    if (error.status === 402 || error.type === "insufficient_quota" ||
      ["insufficient_quota", "credit_balance_exhausted", "billing_hard_limit_reached"].includes(error.code ?? "")) {
      return "billing_error";
    }
    if (error.status === 429) return "rate_limit";
  }
  return "provider_failure";
}

export async function complete(system: string, request: string, schema: z.ZodType,
  client?: Pick<OpenAI, "responses">, maxOutputTokens = 800,
  overrides: { model?: string | undefined; apiKey?: string | undefined } = {}): Promise<Completion> {
  const started = performance.now();
  const model = overrides.model ?? modelName();
  const input = JSON.stringify(request);
  const { $schema: _, ...jsonSchema } = z.toJSONSchema(schema);
  const finish = (result: Omit<Completion, "timing">): Completion => ({
    ...result,
    timing: {
      promptBytes: Buffer.byteLength(system) + Buffer.byteLength(input),
      schemaBytes: Buffer.byteLength(JSON.stringify(jsonSchema)),
      processMs: Math.round(performance.now() - started),
    },
  });
  const apiKey = overrides.apiKey ?? process.env.OPENAI_API_KEY;
  if (!client && !apiKey) return finish({ output: undefined, failure: "missing_credentials", model });
  try {
    const result = await (client ?? new OpenAI({
      apiKey: apiKey!, baseURL: "https://api.openai.com/v1", timeout: 20_000, maxRetries: 0,
    })).responses.create({
      model, instructions: system, input, max_output_tokens: maxOutputTokens, store: false,
      text: { format: { type: "json_schema", name: "recon_result", schema: jsonSchema, strict: true } },
    });
    const usage = result.usage;
    let output: unknown;
    try { output = JSON.parse(result.output_text); } catch { output = undefined; }
    const valid = result.status === "completed" && schema.safeParse(output).success;
    return finish({
      model: result.model, output,
      ...(valid ? {} : { failure: result.incomplete_details?.reason === "max_output_tokens" ? "output_limit" : result.status === "failed" ? "provider_failure" : "malformed_output" }),
      ...(usage && { usage: {
        input: usage.input_tokens, output: usage.output_tokens,
        cacheReadInput: usage.input_tokens_details.cached_tokens, cacheWriteInput: 0,
      } }),
    });
  } catch (error) {
    return finish({ output: undefined, model, failure: failureFor(error) });
  }
}

