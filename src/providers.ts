import OpenAI from "openai";
import { z } from "zod";
import { complete as codexComplete } from "./codex.js";
import type { Completion, ModelFailure } from "./completion.js";
import { complete, failureFor, modelName } from "./model.js";
import { providerSchema, type Overrides, type Provider } from "./provider-options.js";

const adviceOutputBudget = 3200;

const config = {
  codex: { label: "Codex CLI", model: () => process.env.RECON_CODEX_MODEL || "gpt-6.2-sol", setup: "Run codex login on this machine." },
  openai: { label: "OpenAI", model: modelName, setup: "Set OPENAI_API_KEY in .env, with RECON_MODEL if needed." },
  gemini: { label: "Google Gemini", model: () => process.env.RECON_GEMINI_MODEL || "gemini-3.5-flash-lite", setup: "Set GEMINI_API_KEY and optionally RECON_GEMINI_MODEL in .env." },
  anthropic: { label: "Anthropic Claude", model: () => process.env.RECON_ANTHROPIC_MODEL || "claude-haiku-4-5", setup: "Set ANTHROPIC_API_KEY and optionally RECON_ANTHROPIC_MODEL in .env." },
  compatible: { label: "OpenAI-compatible", model: () => process.env.RECON_COMPATIBLE_MODEL || "", setup: "Set RECON_COMPATIBLE_BASE_URL, RECON_COMPATIBLE_MODEL and, if required, RECON_COMPATIBLE_API_KEY in .env." },
};

export function defaultProvider(): Provider {
  return providerSchema.parse(process.env.RECON_PROVIDER || "codex");
}

export function providerOptions() {
  return {
    selected: defaultProvider(),
    options: providerSchema.options.map(id => ({
      id, label: config[id].label, model: config[id].model(), setup: config[id].setup,
    })),
  };
}

const claudeResponse = z.object({
  model: z.string(), stop_reason: z.string().nullable(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: z.object({
    input_tokens: z.number(), output_tokens: z.number(),
    cache_read_input_tokens: z.number().nullish(), cache_creation_input_tokens: z.number().nullish(),
  }).optional(),
});

const geminiResponse = z.object({
  modelVersion: z.string().optional(),
  candidates: z.array(z.object({
    finishReason: z.string().optional(),
    content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })) }).optional(),
  })).optional(),
  usageMetadata: z.object({
    promptTokenCount: z.number(), candidatesTokenCount: z.number().optional(),
    thoughtsTokenCount: z.number().optional(), cachedContentTokenCount: z.number().optional(),
  }).optional(),
});

// The provider's own error message helps with setup problems (a rejected schema, a retired model). It never contains our key.
async function errorDetail(response: Response): Promise<string | undefined> {
  try {
    const body = await response.json() as { error?: { message?: unknown } | string };
    const message = typeof body.error === "string" ? body.error : body.error?.message;
    return typeof message === "string" ? message.slice(0, 300) : undefined;
  } catch { return undefined; }
}

export function httpFailure(response: Response): ModelFailure {
  void response.body?.cancel().catch(() => {});
  if (response.status === 401 || response.status === 403) return "invalid_credentials";
  if (response.status === 402) return "billing_error";
  if (response.status === 404) return "model_unavailable";
  if (response.status === 429) return "rate_limit";
  return "provider_failure";
}

// One model call through the selected provider. The answer is parsed with the caller's schema.
export async function ask(system: string, request: string, schema: z.ZodType, provider = defaultProvider(), overrides: Overrides = {}): Promise<Completion> {
  const parseOutput = (text: string | null | undefined) => {
    try { return schema.parse(JSON.parse(text ?? "")); } catch { return undefined; }
  };
  if (provider === "openai") return complete(system, request, schema, undefined, adviceOutputBudget, overrides);
  const model = overrides.model ?? config[provider].model();
  if (provider === "codex") return codexComplete(system, request, schema, "lean", model, 40_000);
  const started = performance.now();
  const input = JSON.stringify(request);
  const { $schema: _schema, ...jsonSchema } = z.toJSONSchema(schema);
  const finish = (result: Omit<Completion, "timing">): Completion => ({
    ...result,
    timing: {
      promptBytes: Buffer.byteLength(system) + Buffer.byteLength(input),
      schemaBytes: Buffer.byteLength(JSON.stringify(jsonSchema)), processMs: Math.round(performance.now() - started),
    },
  });

  try {
    if (provider === "anthropic") {
      const key = overrides.apiKey ?? process.env.ANTHROPIC_API_KEY;
      if (!key) return finish({ model, output: undefined, failure: "missing_credentials" });
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
        body: JSON.stringify({
          model, max_tokens: adviceOutputBudget, system, messages: [{ role: "user", content: input }],
          output_config: { format: { type: "json_schema", schema: jsonSchema } },
        }),
      });
      if (!response.ok) { const detail = await errorDetail(response.clone()); return finish({ model, output: undefined, failure: httpFailure(response), ...(detail && { detail }) }); }
      const result = claudeResponse.safeParse(await response.json());
      if (!result.success) return finish({ model, output: undefined, failure: "malformed_output" });
      const data = result.data;
      const output = data.stop_reason === "end_turn" ? parseOutput(data.content.find(part => part.type === "text")?.text) : undefined;
      const usage = data.usage;
      return finish({
        model: data.model, output, ...(!output && { failure: data.stop_reason === "max_tokens" ? "output_limit" : "malformed_output" }),
        ...(usage && { usage: {
          input: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
          output: usage.output_tokens, cacheReadInput: usage.cache_read_input_tokens ?? 0,
          cacheWriteInput: usage.cache_creation_input_tokens ?? 0,
        } }),
      });
    }

    if (provider === "gemini") {
      const key = overrides.apiKey ?? process.env.GEMINI_API_KEY;
      if (!key) return finish({ model, output: undefined, failure: "missing_credentials" });
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: input }] }],
          generationConfig: {
            maxOutputTokens: adviceOutputBudget, responseMimeType: "application/json", responseJsonSchema: jsonSchema,
            ...(model === "gemini-2.5-flash" && { thinkingConfig: { thinkingBudget: 0 } }),
          },
        }),
      });
      if (!response.ok) { const detail = await errorDetail(response.clone()); return finish({ model, output: undefined, failure: httpFailure(response), ...(detail && { detail }) }); }
      const result = geminiResponse.safeParse(await response.json());
      if (!result.success) return finish({ model, output: undefined, failure: "malformed_output" });
      const data = result.data;
      const candidate = data.candidates?.[0];
      const output = candidate?.finishReason === "STOP"
        ? parseOutput(candidate.content?.parts.filter(part => !part.thought).map(part => part.text ?? "").join("")) : undefined;
      const usage = data.usageMetadata;
      return finish({
        model: data.modelVersion ?? model, output, ...(!output && { failure: candidate?.finishReason === "MAX_TOKENS" ? "output_limit" : "malformed_output" }),
        ...(usage && { usage: {
          input: usage.promptTokenCount, output: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          cacheReadInput: usage.cachedContentTokenCount ?? 0, cacheWriteInput: 0,
        } }),
      });
    }

    const apiKey = overrides.apiKey ?? (process.env.RECON_COMPATIBLE_API_KEY || "local");
    const baseURL = overrides.baseUrl ?? process.env.RECON_COMPATIBLE_BASE_URL;
    if (!baseURL || !model) return finish({ model, output: undefined, failure: "missing_credentials" });
    const client = new OpenAI({ apiKey, baseURL, timeout: 20_000, maxRetries: 0, fetchOptions: { redirect: "error" } });
    const result = await client.chat.completions.create({
      model, messages: [{ role: "system", content: system }, { role: "user", content: input }],
      max_tokens: adviceOutputBudget,
      response_format: { type: "json_schema", json_schema: { name: "recon_extraction", schema: jsonSchema, strict: true } },
    });
    const choice = result.choices[0];
    const output = choice?.finish_reason === "stop" ? parseOutput(choice.message.content) : undefined;
    const usage = result.usage;
    return finish({
      model: result.model, output, ...(!output && { failure: choice?.finish_reason === "length" ? "output_limit" : "malformed_output" }),
      ...(usage && { usage: {
        input: usage.prompt_tokens, output: usage.completion_tokens,
        cacheReadInput: usage.prompt_tokens_details?.cached_tokens ?? 0, cacheWriteInput: 0,
      } }),
    });
  } catch (error) {
    const failure = error instanceof Error && error.name === "TimeoutError" ? "timeout" : failureFor(error);
    return finish({ model, output: undefined, failure });
  }
}
