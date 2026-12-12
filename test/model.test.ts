import test from "node:test";
import assert from "node:assert/strict";
import OpenAI from "openai";
import { complete } from "../src/model.js";
import { z } from "zod";

const intentSchema = z.strictObject({ intent: z.enum(["release", "other", "unclear"]) });

function mock(fetch: typeof globalThis.fetch) {
  return new OpenAI({ apiKey: "unit-test", fetch, maxRetries: 0, timeout: 100 });
}

test("Responses API uses one bounded structured request and returns usage", async () => {
  let calls = 0;
  const client = mock(async (_, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 800);
    assert.equal(body.text.format.strict, true);
    assert.equal(body.tools, undefined);
    return Response.json({
      object: "response", status: "completed", model: "model-resolved-by-api",
      output: [{ type: "message", content: [{ type: "output_text", text: '{"intent":"release"}' }] }],
      usage: { input_tokens: 80, output_tokens: 5, input_tokens_details: { cached_tokens: 0 } },
    });
  });
  const result = await complete("instructions", "request", intentSchema, client);
  assert.equal(calls, 1);
  assert.equal(result.failure, undefined);
  assert.equal(result.model, "model-resolved-by-api");
  assert.equal(result.usage?.input, 80);
  assert.deepEqual(result.output, { intent: "release" });
});

for (const [status, failure, code, type] of [
  [401, "invalid_credentials"], [404, "model_unavailable"], [429, "rate_limit"], [503, "provider_failure"],
  [402, "billing_error"], [429, "billing_error", "insufficient_quota"],
  [429, "billing_error", "credit_balance_exhausted", "insufficient_quota"],
] as const) {
  test(`Responses API returns sanitized ${failure} without retries`, async () => {
    let calls = 0;
    const client = mock(async () => {
      calls++;
      return Response.json({ error: { message: "sensitive upstream message", code, type } }, { status });
    });
    const result = await complete("instructions", "request", intentSchema, client);
    assert.equal(calls, 1);
    assert.equal(result.failure, failure);
    assert.ok(!JSON.stringify(result).includes("sensitive"));
  });
}

test("Responses API refuses incomplete and malformed model output", async () => {
  const client = mock(async () => Response.json({ status: "incomplete", model: "mock", output: [] }));
  assert.equal((await complete("instructions", "request", intentSchema, client)).failure, "malformed_output");
});

test("Responses API maps an SDK timeout", async () => {
  const client = mock(async (_, init) => {
    await new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    throw new Error("unreachable");
  });
  assert.equal((await complete("instructions", "request", intentSchema, client)).failure, "timeout");
});

test("Responses API reports output truncation as incomplete instead of a policy decision", async () => {
  const client = mock(async () => Response.json({
    object: "response", status: "incomplete", model: "mock", output: [],
    incomplete_details: { reason: "max_output_tokens" },
  }));
  assert.equal((await complete("instructions", "request", intentSchema, client)).failure, "output_limit");
});
