import { toCel, type Value } from "./cel.js";
import type { FactDef } from "./rules.js";

// What an omitted request fact means. Compared in eval/experiments.ts (results in docs/evaluation.md):
//   closed   omitted bool => false                                 
//   open     omitted       => unknown                               (asks about everything unmentioned)
//   typed    omitted activity fact => false, any other => unknown   (policy authors mark gating activities)
//   screened omitted       => unknown, including activities         (extractor must answer every activity)
export type Strategy = "closed" | "open" | "typed" | "screened";

export type TrustedRecord = { name: string; scope?: Record<string, string>; validUntil?: string; revoked?: boolean };
// Everything the server knows independently of the request. Nothing here can come from model output.
export type Context = {
  now: string; timeZone?: string;
  scope?: Record<string, string>; // identifies what is being acted on, e.g. { release: "build-42", environment: "production" }
  records?: TrustedRecord[]; // verified approvals and checks
  data?: Record<string, Value>; // other trusted values
  maps?: Record<string, Record<string, string>>; // trusted lookup tables, e.g. destination status by name
};

export type Bound = { bindings: Record<string, unknown>; rejected: string[] };

const fits = (type: FactDef["type"], value: unknown): value is Value =>
  type === "bool" ? typeof value === "boolean" : type === "string" ? typeof value === "string"
  : type === "int" ? Number.isSafeInteger(value) : Array.isArray(value) && value.every(item => Number.isSafeInteger(item));

export function bindFacts(facts: Map<string, FactDef>, given: Record<string, Value | null>, strategy: Strategy): Bound {
  const bindings: Record<string, unknown> = {};
  const rejected: string[] = [];
  for (const [name, def] of facts) {
    if (def.source !== "request") continue;
    if (name in given) {
      const stated = given[name];
      // A value of the wrong type is an extraction failure. It becomes unknown, never a crash and never a guess.
      if (stated !== null && stated !== undefined && !fits(def.type, stated)) rejected.push(name);
      else if (stated !== null && stated !== undefined) bindings[name] = toCel(def.type, stated);
    } else if (def.type === "bool" && (strategy === "closed" || (strategy === "typed" && def.activity))) {
      bindings[name] = false;
    }
  }
  return { bindings, rejected };
}

export function bindTrusted(facts: Map<string, FactDef>, context: Context, bindings: Record<string, unknown>): void {
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: context.timeZone ?? "UTC" }).format(new Date(context.now));
  const data: Record<string, Value> = { weekday, ...context.data };
  const now = new Date(context.now).getTime();
  for (const [name, def] of facts) {
    const resolve = def.source === "trusted" ? def.resolve : undefined;
    if (!resolve) continue;
    if (resolve.from === "context") {
      const found = data[resolve.key];
      if (found !== undefined) bindings[name] = toCel(def.type, found);
    } else if (resolve.from === "record") {
      // No record is not unknown: a missing approval is a missing approval.
      bindings[name] = (context.records ?? []).some(record => record.name === resolve.name && !record.revoked
        && (record.validUntil === undefined || new Date(record.validUntil).getTime() > now)
        && (resolve.scope ?? []).every(key => context.scope?.[key] !== undefined && record.scope?.[key] === context.scope[key]));
    } else {
      const key = bindings[resolve.by];
      const found = typeof key === "string" ? context.maps?.[resolve.map]?.[key] : undefined;
      if (found !== undefined) bindings[name] = found;
    }
  }
}
