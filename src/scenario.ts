import { z } from "zod";
import { overridesSchema, providerSchema } from "./provider-options.js";
import { environmentSchema, runtimeContext, type Release, type ReleaseFacts, type Runtime } from "./assess.js";
import type { TrustedRecord } from "./engine/bind.js";

const scenarioFields = { environment: environmentSchema };
const simulatedFields = {
  ...scenarioFields, day: z.enum(["friday", "thursday"]),
  example: z.enum(["maya", "security_migration", "incident_transfer"]).optional(),
  approval: z.enum(["missing", "matching", "different_environment", "expired", "revoked"]),
};
export const fixtureSchema = z.strictObject({ mode: z.literal("simulation"), ...simulatedFields });
export const scenario = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("live"), ...scenarioFields }),
  fixtureSchema,
]);
export type Scenario = z.infer<typeof scenario>;
export const requestSchema = z.strictObject({ scenario, provider: providerSchema.optional(), ...overridesSchema.shape, request: z.string().trim().min(1).max(4_000) });

// A simulation replaces the server's clock and approval records with mock ones, and says so in every result.
export function resolveScenario(input: Scenario, getRuntime: typeof runtimeContext): { release: Release; runtime: Runtime; facts: ReleaseFacts } {
  const release: Release = { id: "playground-build", environment: input.environment };
  if (input.mode === "live") return { release, runtime: getRuntime(), facts: {} };
  const now = new Date(input.day === "friday" ? "2026-12-11T15:00:00Z" : "2026-12-10T15:00:00Z");
  const hour = 3_600_000;
  const grant = (name: string, environment = release.environment): TrustedRecord => ({
    name, scope: { release: release.id, environment }, validUntil: new Date(now.getTime() + hour).toISOString(),
  });
  const records: TrustedRecord[] = [];
  if (input.approval !== "missing") {
    const onCall = grant("on_call", input.approval === "different_environment" ? (release.environment === "production" ? "staging" : "production") : release.environment);
    if (input.approval === "expired") onCall.validUntil = new Date(now.getTime() - 1).toISOString();
    if (input.approval === "revoked") onCall.revoked = true;
    records.push(onCall);
  }
  let facts: ReleaseFacts = {};
  const maps: Record<string, Record<string, string>> = {};
  if (input.example === "security_migration") { facts = { auth: true, destructive: true }; records.push(grant("security_review")); }
  if (input.example === "incident_transfer") {
    facts = { emergency: true, customerData: true, destination: "Unapproved Analytics" };
    records.push(grant("incident_commander"));
    maps.destinations = { "Unapproved Analytics": "unapproved" };
  }
  return {
    release, facts,
    runtime: { now: now.toISOString(), timeZone: "UTC", clockSource: "mock_fixture", approvals: "mock_fixture", scope: { ...release }, records, maps },
  };
}
