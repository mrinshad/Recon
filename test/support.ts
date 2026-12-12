import type { Runtime } from "../src/assess.js";

// Builders for the structured answer a model returns for the extraction call.
export const fact = (name: string, value: string | null, quote: string | null = null) => ({ fact: name, value, quote });
type ActionOutput = { label?: string; mode?: string; facts?: ReturnType<typeof fact>[]; topics?: string[] };
export const extraction = (...actions: ActionOutput[]) => ({
  actions: actions.map(action => ({ label: action.label ?? "action", mode: action.mode ?? "perform", facts: action.facts ?? [], topics: action.topics ?? [] })),
});
export const asked = (...actions: ActionOutput[]) => ({ output: extraction(...actions) });

export const releaseRequest = "I've fixed the authentication bug. How do I release this fix?";
export const releaseAnswer = asked({ label: "release", facts: [fact("releasing", "true", "release this fix")] });
export const runtimeAt = (iso: string): Runtime => ({ now: iso, timeZone: "UTC", clockSource: "runtime", approvals: "no_integration" });
