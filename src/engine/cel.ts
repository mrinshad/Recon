import { Environment, EvaluationError } from "@marcbachmann/cel-js";

// Three-valued result of a boolean CEL condition.
//   unknown: a declared fact had no value (CEL code `unknown_variable`). Not permission, not a prohibition.
//   error:   anything else (type mismatch, division by zero, non-boolean result). Never treated as permission.
export type Tri =
  | { state: "true" | "false" }
  | { state: "unknown"; missing: string[] }
  | { state: "error"; message: string };

export type FactType = "bool" | "int" | "string" | "list<int>";
export type Value = boolean | number | string | number[];

export function makeEnv(types: Iterable<[string, FactType]>): Environment {
  const env = new Environment({ unlistedVariablesAreDyn: false });
  for (const [name, type] of types) env.registerVariable(name, type);
  return env;
}

// Static check at load time: parses, type-checks against declared facts, requires a boolean,
// and rejects has(), which would silently turn an unknown fact into false.
export function lintCondition(env: Environment, expression: string): string | null {
  if (/\bhas\s*\(/.test(expression)) return "has() is not allowed: it would turn an unknown fact into false";
  const result = env.check(expression);
  if (!result.valid) return `${result.error?.name ?? "Error"}: ${String((result.error as { summary?: string } | undefined)?.summary ?? result.error?.message ?? "invalid expression")}`;
  return result.type === "bool" ? null : `expression must be boolean, got ${result.type}`;
}

// CEL wants BigInt for int variables; JS numbers are doubles and fail the int type check.
export function toCel(type: FactType, value: Value): unknown {
  if (type === "int") return BigInt(value as number);
  if (type === "list<int>") return (value as number[]).map(item => BigInt(item));
  return value;
}

const compiled = new WeakMap<Environment, Map<string, (bindings: Record<string, unknown>) => unknown>>();

export function evalCondition(env: Environment, expression: string, bindings: Record<string, unknown>): Tri {
  let cache = compiled.get(env);
  if (!cache) compiled.set(env, cache = new Map());
  try {
    let run = cache.get(expression);
    if (!run) cache.set(expression, run = env.parse(expression) as (bindings: Record<string, unknown>) => unknown);
    const value = run(bindings);
    if (value === true) return { state: "true" };
    if (value === false) return { state: "false" };
    return { state: "error", message: `non-boolean result: ${String(value)}` };
  } catch (error) {
    if (error instanceof EvaluationError && error.code === "unknown_variable") {
      const name = /^Unknown variable: (.+)$/.exec(error.summary)?.[1];
      return { state: "unknown", missing: name ? [name] : [] };
    }
    return { state: "error", message: error instanceof Error ? error.message.split("\n")[0] ?? "error" : "error" };
  }
}
