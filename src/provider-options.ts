import { z } from "zod";

export const providerSchema = z.enum(["codex", "openai", "gemini", "anthropic", "compatible"]);
export type Provider = z.infer<typeof providerSchema>;
export const providerOptionsSchema = z.object({
  selected: providerSchema,
  options: z.array(z.object({
    id: providerSchema, label: z.string(), model: z.string(), setup: z.string(),
  })),
});

const httpUrl = z.url({ protocol: /^https?$/ }).max(500);
export const overridesSchema = z.strictObject({
  model: z.string().trim().min(1).max(200).optional(),
  apiKey: z.string().trim().min(1).max(500).optional(),
  baseUrl: httpUrl.optional(),
});
export type Overrides = z.infer<typeof overridesSchema>;

export const storedSettingsSchema = z.object({
  provider: providerSchema.optional(),
  profiles: z.partialRecord(providerSchema, overridesSchema),
});
export type StoredSettings = z.infer<typeof storedSettingsSchema>;

// Browser storage is untrusted input: anything malformed resets to defaults.
export function parseStoredSettings(raw: unknown): StoredSettings {
  const parsed = storedSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : { profiles: {} };
}
