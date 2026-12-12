import type { Action } from "../src/engine/evaluate.js";
import type { Context, TrustedRecord } from "../src/engine/bind.js";
import type { Value } from "../src/engine/cel.js";
import { loadKnowledge, type KB } from "../src/engine/rules.js";

export const knowledgeDir = new URL("../../knowledge", import.meta.url).pathname;
let cached: KB | undefined;
export const northwind = (): KB => cached ??= loadKnowledge(knowledgeDir);

// A case is written the way a person would describe the situation: which day, which verified approvals exist.
export type Situation = { day?: "fri" | "thu"; grant?: string[]; otherBuild?: string[] };
const scope = { release: "b42", environment: "production", customer: "c1", employee: "e1" };
export const destinations = { "Acme Analytics": "approved", "ShadyCorp": "unapproved" };

export function contextFor(situation: Situation = {}): Context {
  const record = (name: string, other: boolean): TrustedRecord => ({ name, scope: other ? { ...scope, release: "b41" } : scope });
  return {
    now: situation.day === "fri" ? "2026-12-11T12:00:00Z" : "2026-12-10T12:00:00Z",
    scope,
    records: [...(situation.grant ?? []).map(name => record(name, false)), ...(situation.otherBuild ?? []).map(name => record(name, true))],
    maps: { destinations },
  };
}

// A dense extraction answers every gating question, so an omitted answer can be read as unknown instead of false.
export const dense = (facts: Record<string, Value | null>): Record<string, Value | null> => ({
  ...Object.fromEntries([...northwind().facts].filter(([, def]) => def.source === "request" && def.activity).map(([name]) => [name, false])), ...facts,
});

export type Gold = { name: string; situation?: Situation; actions: Action[]; decision: string; perAction?: string[]; applies?: string[]; guidance?: string[] };
export const act = (label: string, facts: Record<string, Value | null>, rest: Partial<Action> = {}): Action => ({ label, mode: "perform", facts, ...rest });
