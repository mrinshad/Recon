import assert from "node:assert/strict";
import test from "node:test";
import { listModels } from "../src/model-list.js";

type Seen = { url: string; headers: Headers };
function mockFetch(t: test.TestContext, respond: (url: string) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit) => {
    seen.push({ url: String(input), headers: new Headers(init.headers) });
    return respond(String(input));
  });
  return seen;
}

test("OpenAI lists only chat-capable models with a bearer key", async t => {
  const seen = mockFetch(t, () => Response.json({ data: [{ id: "gpt-x" }, { id: "text-embedding-3-small" }, { id: "whisper-1" }, { id: "o4-mini" }] }));
  assert.deepEqual(await listModels("openai", { apiKey: "k" }),
    { models: [{ id: "gpt-x", label: "gpt-x" }, { id: "o4-mini", label: "o4-mini" }] });
  assert.equal(seen[0]?.url, "https://api.openai.com/v1/models");
  assert.equal(seen[0]?.headers.get("Authorization"), "Bearer k");
});

test("Gemini keeps generateContent models and sends the key in a header", async t => {
  const seen = mockFetch(t, () => Response.json({ models: [
    { name: "models/gemini-a", displayName: "Gemini A", supportedGenerationMethods: ["generateContent"] },
    { name: "models/embed-a", displayName: "Embed", supportedGenerationMethods: ["embedContent"] },
    { name: "models/gemini-a-tts", displayName: "TTS", supportedGenerationMethods: ["generateContent"] },
  ] }));
  assert.deepEqual(await listModels("gemini", { apiKey: "g-key" }), { models: [{ id: "gemini-a", label: "Gemini A" }] });
  assert.ok(!seen[0]?.url.includes("g-key"));
  assert.equal(seen[0]?.headers.get("x-goog-api-key"), "g-key");
});

test("Anthropic and compatible endpoints list models", async t => {
  const seen = mockFetch(t, url => url.startsWith("https://api.anthropic.com")
    ? Response.json({ data: [{ id: "claude-a", display_name: "Claude A" }] })
    : Response.json({ data: [{ id: "local-1" }] }));
  assert.deepEqual(await listModels("anthropic", { apiKey: "a" }), { models: [{ id: "claude-a", label: "Claude A" }] });
  assert.equal(seen[0]?.headers.get("x-api-key"), "a");
  assert.ok(seen[0]?.headers.get("anthropic-version"));
  assert.deepEqual(await listModels("compatible", { apiKey: "c", baseUrl: "http://127.0.0.1:1/v1/" }), { models: [{ id: "local-1", label: "local-1" }] });
  assert.equal(seen[1]?.url, "http://127.0.0.1:1/v1/models");
  assert.equal(seen[1]?.headers.get("Authorization"), "Bearer c");
});

test("failures map to categories and never expose the key", async t => {
  mockFetch(t, () => new Response("bad key secret-key-123", { status: 401 }));
  assert.deepEqual(await listModels("openai", { apiKey: "secret-key-123" }), { failure: "invalid_credentials" });
  t.mock.restoreAll();
  mockFetch(t, () => new Response("", { status: 429 }));
  assert.deepEqual(await listModels("openai", { apiKey: "k" }), { failure: "rate_limit" });
  t.mock.restoreAll();
  mockFetch(t, () => Response.json({ unexpected: true }));
  assert.deepEqual(await listModels("openai", { apiKey: "k" }), { failure: "malformed_output" });
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => { throw Object.assign(new Error("secret-key-123"), { name: "TimeoutError" }); });
  assert.deepEqual(await listModels("openai", { apiKey: "k" }), { failure: "timeout" });
});

test("missing credentials and unsupported providers fail without a request", async t => {
  const seen = mockFetch(t, () => Response.json({}));
  const saved = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, RECON_COMPATIBLE_BASE_URL: process.env.RECON_COMPATIBLE_BASE_URL };
  delete process.env.OPENAI_API_KEY; delete process.env.RECON_COMPATIBLE_BASE_URL;
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  assert.deepEqual(await listModels("openai", {}), { failure: "missing_credentials" });
  assert.deepEqual(await listModels("compatible", { apiKey: "k" }), { failure: "missing_credentials" });
  assert.deepEqual(await listModels("codex", {}), { failure: "missing_credentials" });
  assert.equal(seen.length, 0);
});
