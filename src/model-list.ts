import { z } from "zod";
import { httpFailure } from "./providers.js";
import type { ModelFailure } from "./completion.js";
import type { Overrides, Provider } from "./provider-options.js";

export type ModelChoice = { id: string; label: string };
export type ModelList = { models: ModelChoice[] } | { failure: ModelFailure };

const openaiList = z.object({ data: z.array(z.object({ id: z.string() })) });
const anthropicList = z.object({ data: z.array(z.object({ id: z.string(), display_name: z.string().optional() })) });
const geminiList = z.object({ models: z.array(z.object({
  name: z.string(), displayName: z.string().optional(), supportedGenerationMethods: z.array(z.string()).optional(),
})) });

const notChat = /embed|tts|whisper|image|audio|realtime|transcribe|moderation|search|live/i;

// The key stays in request headers: it must never reach a URL, log or error text.
async function get(url: string, headers: Record<string, string>) {
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return { failure: httpFailure(response) };
  return { body: await response.json().catch(() => undefined) as unknown };
}

export async function listModels(provider: Provider, { apiKey, baseUrl }: Pick<Overrides, "apiKey" | "baseUrl">): Promise<ModelList> {
  try {
    if (provider === "codex") return { failure: "missing_credentials" };
    const key = apiKey ?? (provider === "openai" ? process.env.OPENAI_API_KEY
      : provider === "gemini" ? process.env.GEMINI_API_KEY
      : provider === "anthropic" ? process.env.ANTHROPIC_API_KEY : process.env.RECON_COMPATIBLE_API_KEY);
    const base = baseUrl ?? process.env.RECON_COMPATIBLE_BASE_URL;
    if (provider === "compatible" ? !base : !key) return { failure: "missing_credentials" };
    const url = provider === "openai" ? "https://api.openai.com/v1/models"
      : provider === "anthropic" ? "https://api.anthropic.com/v1/models?limit=1000"
      : provider === "gemini" ? "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000"
      : `${base!.replace(/\/+$/, "")}/models`;
    const headers: Record<string, string> = provider === "gemini" ? { "x-goog-api-key": key! }
      : provider === "anthropic" ? { "x-api-key": key!, "anthropic-version": "2023-06-01" }
      : { Authorization: `Bearer ${key ?? "local"}` };
    const fetched = await get(url, headers);
    if (fetched.failure) return { failure: fetched.failure };
    const body = fetched.body;
    if (provider === "gemini") {
      const parsed = geminiList.safeParse(body);
      if (!parsed.success) return { failure: "malformed_output" };
      return { models: parsed.data.models
        .filter(model => model.supportedGenerationMethods?.includes("generateContent") && !notChat.test(model.name))
        .map(model => ({ id: model.name.replace(/^models\//, ""), label: model.displayName ?? model.name })) };
    }
    if (provider === "anthropic") {
      const parsed = anthropicList.safeParse(body);
      return parsed.success ? { models: parsed.data.data.map(model => ({ id: model.id, label: model.display_name ?? model.id })) }
        : { failure: "malformed_output" };
    }
    const parsed = openaiList.safeParse(body);
    if (!parsed.success) return { failure: "malformed_output" };
    const ids = parsed.data.data.map(model => model.id);
    return { models: (provider === "openai" ? ids.filter(id => /^(gpt-|chatgpt|o\d)/.test(id) && !notChat.test(id)) : ids)
      .map(id => ({ id, label: id })) };
  } catch (error) {
    return { failure: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "provider_failure" };
  }
}
