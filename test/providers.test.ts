import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { ask } from "../src/providers.js";

const schema = z.strictObject({ actions: z.array(z.strictObject({ label: z.string(), mode: z.enum(["perform"]) })) });
const action = { actions: [{ label: "release", mode: "perform" }] };
const system = "Extract facts.";

test("Claude and Gemini send structured requests and validate returned action", async t => {
  const previousClaude = process.env.ANTHROPIC_API_KEY;
  const previousGemini = process.env.GEMINI_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test-claude";
  process.env.GEMINI_API_KEY = "test-gemini";
  t.after(() => {
    if (previousClaude === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previousClaude;
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGemini;
  });
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    const headers = new Headers(init.headers);
    if (url === "https://api.anthropic.com/v1/messages") {
      sent.push("anthropic");
      assert.equal(headers.get("x-api-key"), "test-claude");
      assert.equal(request.output_config.format.type, "json_schema");
      return Response.json({
        model: "test-claude", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(action) }],
        usage: { input_tokens: 100, output_tokens: 20 },
      });
    }
    assert.match(url, /^https:\/\/generativelanguage.googleapis.com\/v1beta\/models\//);
    sent.push("gemini");
    assert.equal(headers.get("x-goog-api-key"), "test-gemini");
    assert.equal(request.generationConfig.responseMimeType, "application/json");
    assert.ok(request.generationConfig.responseJsonSchema.properties.actions);
    return Response.json({
      modelVersion: "test-gemini", candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(action) }] } }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
    });
  });
  for (const provider of ["anthropic", "gemini"] as const) {
    const result = await ask(system, "Can I release my build?", schema, provider);
    assert.deepEqual(result.output, action);
    assert.equal(result.usage?.output, 20);
    assert.equal(result.failure, undefined);
  }
  assert.deepEqual(sent, ["anthropic", "gemini"]);
});

test("compatible providers use the configured endpoint without falling back to OpenAI", async t => {
  const config = {
    RECON_COMPATIBLE_BASE_URL: "http://127.0.0.1:9999/v1",
    RECON_COMPATIBLE_MODEL: "test-model",
    RECON_COMPATIBLE_API_KEY: "test-compatible",
  };
  const previous = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  Object.assign(process.env, config);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit) => {
    calls++;
    assert.equal(String(input), "http://127.0.0.1:9999/v1/chat/completions");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer test-compatible");
    const request = JSON.parse(String(init.body));
    assert.equal(request.model, "test-model");
    assert.equal(request.response_format.type, "json_schema");
    return Response.json({
      model: "test-model", choices: [{ finish_reason: "stop", message: { content: JSON.stringify(action) } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    });
  });
  assert.deepEqual((await ask(system, "Can I release?", schema, "compatible")).output, action);
  assert.equal(calls, 1);
});

test("UI overrides replace environment keys, models and base URL", async t => {
  const previous = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    RECON_COMPATIBLE_BASE_URL: process.env.RECON_COMPATIBLE_BASE_URL, RECON_COMPATIBLE_MODEL: process.env.RECON_COMPATIBLE_MODEL };
  for (const key of Object.keys(previous)) delete process.env[key];
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const seen: { url: string; headers: Headers; body: { model?: string } }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit) => {
    const url = String(input);
    seen.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    if (url.includes("generativelanguage")) return Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(action) }] } }] });
    if (url.includes("anthropic")) return Response.json({
      model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(action) }] });
    return Response.json({ model: "m", choices: [{ finish_reason: "stop", message: { content: JSON.stringify(action) } }] });
  });
  assert.deepEqual((await ask(system, "x", schema, "gemini", { apiKey: "ui-key", model: "ui-model" })).output, action);
  assert.ok(seen[0]?.url.endsWith("/models/ui-model:generateContent"));
  assert.equal(seen[0]?.headers.get("x-goog-api-key"), "ui-key");
  assert.deepEqual((await ask(system, "x", schema, "anthropic", { apiKey: "ui-claude", model: "ui-claude-model" })).output, action);
  assert.equal(seen[1]?.headers.get("x-api-key"), "ui-claude");
  assert.equal(seen[1]?.body.model, "ui-claude-model");
  const compatible = await ask(system, "x", schema, "compatible", { apiKey: "ui-c", model: "ui-cm", baseUrl: "http://127.0.0.1:1/v1" });
  assert.deepEqual(compatible.output, action);
  assert.equal(seen[2]?.url, "http://127.0.0.1:1/v1/chat/completions");
  assert.equal(seen[2]?.headers.get("Authorization"), "Bearer ui-c");
  assert.equal(seen[2]?.body.model, "ui-cm");
});
