import { loadServerEnv } from "../src/env.js";

// Live runs cost money. They only start when the budget variable covers every call the run could make.
export function requireLiveBudget(calls: number, keyName: string) {
  loadServerEnv();
  const budget = Number(process.env.RECON_LIVE_CALL_BUDGET);
  if (!Number.isSafeInteger(budget) || budget < calls) {
    throw new Error(`Set RECON_LIVE_CALL_BUDGET to at least ${calls} to opt into this run.`);
  }
  if (!process.env[keyName]) throw new Error(`Set ${keyName} before running live evaluations.`);
}
