import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPlayground } from "../src/playground.js";
import { createServer as createMcpServer } from "../src/server.js";
import { ask } from "../src/providers.js";
import { asked, fact, releaseAnswer, releaseRequest, runtimeAt } from "./support.js";

const simulated = { mode: "simulation", day: "friday", environment: "production", approval: "missing" };
const request = releaseRequest;

async function withServer(options: Parameters<typeof createPlayground>[0], run: (
  get: (path: string) => Promise<Response>,
  post: (path: string, input: unknown, raw?: boolean, origin?: string, accept?: string) => Promise<Response>,
) => Promise<void>) {
  const server = createPlayground(options);
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    await run(path => fetch(base + path), (path, input, raw, origin, accept) => fetch(base + path, {
      method: "POST", body: raw ? String(input) : JSON.stringify(input),
      headers: { "Content-Type": "application/json", ...(origin && { Origin: origin }), ...(accept && { Accept: accept }) },
    }));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test("HTTP advice and simulation use distinct live and mock contexts", async () => {
  let models = 0;
  await withServer({
    askModel: async () => { models++; return releaseAnswer; },
    getRuntime: () => runtimeAt("2026-12-10T12:00:00Z"),
  }, async (_, post) => {
    const decision = await (await post("/api/decision", { request, scenario: simulated })).json();
    assert.equal(decision.decision, "approval_required");
    assert.equal(decision.actions[0].policies.find((policy: { id: string }) => policy.id === "FRIDAY-SIGNOFF").requirements[0].state, "missing");
    assert.equal(decision.trace.clock.source, "mock_fixture");
    assert.equal(decision.trace.clock.weekday, "Fri");
    const live = await (await post("/api/decision", { request, scenario: { mode: "live", environment: "staging" } })).json();
    assert.equal(live.trace.clock.weekday, "Thu");
    assert.equal(live.trace.clock.source, "runtime");
    assert.equal(live.trace.approvals, "no_integration");
    assert.equal(live.decision, "no_applicable_restriction");
    for (const [approval, allowed] of [["matching", true], ["missing", false], ["different_environment", false],
      ["expired", false], ["revoked", false]] as const) {
      const result = await (await post("/api/simulate", { ...simulated, approval })).json();
      assert.equal(result.simulated, allowed);
      assert.equal(result.trace.stages.some((stage: { name: string }) => stage.name === "extraction"), false);
    }
    assert.equal(models, 2);
  });
});

test("HTTP rejects forged live context, invalid bodies and cross-site requests", async () => {
  await withServer({ askModel: async () => { assert.fail("Unexpected model call"); } }, async (_, post) => {
    const live = { mode: "live", environment: "staging" };
    for (const fields of [{ day: "thursday" }, { now: "2026-12-10" }, { approval: "matching" }, { role: "on_call" }]) {
      assert.equal((await post("/api/decision", { request, scenario: { ...live, ...fields } })).status, 400);
    }
    assert.equal((await post("/api/decision", "{", true)).status, 400);
    assert.equal((await post("/api/decision", { request: " ", scenario: live })).status, 400);
    assert.equal((await post("/api/decision", "x".repeat(33_000), true)).status, 413);
    assert.equal((await post("/api/simulate", simulated, false, "https://example.org")).status, 403);
  });
});

test("HTTP accepts overlapping advice requests while the simulator works", async () => {
  let signalEntered!: () => void;
  let signalRelease!: () => void;
  const entered = new Promise<void>(resolve => { signalEntered = resolve; });
  const release = new Promise<void>(resolve => { signalRelease = resolve; });
  let calls = 0;
  await withServer({
    askModel: async () => {
      if (++calls === 2) signalEntered();
      await release;
      return releaseAnswer;
    },
  }, async (_, post) => {
    const first = post("/api/decision", { request, scenario: simulated });
    const second = post("/api/decision", { request, scenario: simulated });
    try {
      await entered;
      const result = await (await post("/api/simulate", simulated)).json();
      assert.equal(result.simulated, false);
    } finally {
      signalRelease();
      const results = await Promise.all([first, second]);
      assert.ok(results.every(result => result.status === 200));
    }
  });
});

test("HTTP server-owned multipolicy simulation combines checks and resolves the scoped exception", async () => {
  await withServer({ askModel: async () => { assert.fail("Simulation must not call the model"); } }, async (_, post) => {
    const response = await post("/api/simulate", { ...simulated, example: "incident_transfer" });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.simulated, false);
    assert.equal(result.decision, "restricted_action");
    const policies: { id: string; prohibitions: { state: string }[]; requirements: { id: string; state: string; waivedBy?: string }[] }[] = result.actions[0].policies;
    const byId = (id: string) => policies.find(policy => policy.id === id)!;
    assert.deepEqual(byId("FRIDAY-SIGNOFF").requirements.map(item => [item.state, item.waivedBy]), [["waived", "INCIDENT-FRIDAY-EXCEPTION"]]);
    assert.equal(byId("INCIDENT-RELEASE").requirements[0]!.state, "verified");
    assert.equal(byId("DATA-SHARING").prohibitions[0]!.state, "true");
    const security = await (await post("/api/simulate", { ...simulated, approval: "matching", example: "security_migration" })).json();
    assert.equal(security.simulated, false);
    assert.equal(security.decision, "approval_required");
    const backup = security.actions[0].policies.find((item: { id: string }) => item.id === "MIGRATION-BACKUP");
    assert.equal(backup.requirements[0].state, "missing");
    assert.equal(security.actions[0].policies.find((item: { id: string }) => item.id === "SECURITY-REVIEW").requirements[0].state, "verified");
    assert.equal((await post("/api/simulate", { mode: "live", environment: "production", example: "incident_transfer" })).status, 400);
  });
});

test("Playground routes both operations to MCP and rejects malformed structured results", async () => {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const calls: string[] = [];
  const fake = new McpServer({ name: "test", version: "1.0.0" });
  for (const tool of ["recon_advise", "recon_simulate_release"]) {
    fake.registerTool(tool, {}, () => {
      calls.push(tool);
      return { content: [], structuredContent: { decision: "approval_required" } };
    });
  }
  let connections = 0;
  let closed = false;
  const connect = fake.connect.bind(fake);
  fake.connect = async transport => { connections++; await connect(transport); };
  const close = fake.close.bind(fake);
  fake.close = async () => { closed = true; await close(); };

  await withServer({ createMcp: () => fake }, async (_, post) => {
    const response = await post("/api/decision", { request, scenario: simulated });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /invalid MCP result/);
    assert.equal((await post("/api/simulate", simulated)).status, 502);
    assert.deepEqual(calls, ["recon_advise", "recon_simulate_release"]);
    assert.equal(connections, 1);
  });
  assert.equal(closed, true);
});

test("HTTP streams MCP progress before the final decision", { timeout: 5_000 }, async () => {
  let finish!: () => void;
  const paused = new Promise<void>(resolve => { finish = resolve; });
  await withServer({
    askModel: async () => {
      await paused;
      return releaseAnswer;
    },
  }, async (_, post) => {
    const events: { type: string; stage?: string; result?: { decision: string } }[] = [];
    try {
      const response = await post("/api/decision", { request, scenario: simulated }, false, undefined, "application/x-ndjson");
      assert.equal(response.headers.get("content-type"), "application/x-ndjson");
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const lines = (pending + chunk.value).split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const event = JSON.parse(line);
          events.push(event);
          if (event.stage === "interpreting") finish();
        }
      }
      assert.deepEqual(events.map(event => event.stage ?? event.type),
        ["connecting", "interpreting", "checking_policies", "result"]);
      assert.equal(events.at(-1)?.result?.decision, "approval_required");
    } finally {
      finish();
    }
  });
});

test("Playground sends provider selection through MCP without returning credentials", async () => {
  let selected: string | undefined;
  await withServer({
    askModel: async (_system, _request, _schema, provider) => {
      selected = provider;
      return releaseAnswer;
    },
  }, async (get, post) => {
    const config = await (await get("/api/providers")).json();
    assert.deepEqual(config.options.map((option: { id: string }) => option.id),
      ["codex", "openai", "gemini", "anthropic", "compatible"]);
    assert.ok(config.options.every((option: object) => Object.keys(option).sort().join(",") === "id,label,model,setup"));
    const result = await post("/api/decision", { request, scenario: simulated, provider: "gemini" });
    assert.equal(result.status, 200);
    assert.equal(selected, "gemini");
    assert.equal((await post("/api/decision", { request, scenario: simulated, provider: "unlisted" })).status, 400);
  });
});

test("informational answers survive the MCP and HTTP response schemas", async () => {
  await withServer({
    askModel: async () => asked({ label: "ask about sharing logins", mode: "ask_about", topics: ["security"] }),
  }, async (_, post) => {
    const response = await post("/api/decision", {
      request: "Can my colleague borrow my login?", scenario: { mode: "live", environment: "production" },
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.decision, "informational");
    const topic = result.actions[0].topicPolicies.find((item: { id: string }) => item.id === "CREDENTIAL-SHARING");
    assert.equal(topic.path, "knowledge/northwind/security.md");
    assert.equal(topic.executable, true);
    assert.ok(result.coverage["text-only"] > 0);
  });
});

test("Playground passes model, key and base URL overrides to the model call and never returns them", async () => {
  let received: unknown[] = [];
  await withServer({
    askModel: async (...args: unknown[]) => { received = args; return releaseAnswer; },
  }, async (_, post) => {
    const overrides = { model: "m", apiKey: "secret-ui-key", baseUrl: "https://example.test/v1" };
    const response = await post("/api/decision", { request, scenario: simulated, provider: "compatible", ...overrides });
    assert.equal(response.status, 200);
    assert.deepEqual(received.slice(3), ["compatible", overrides]);
    assert.ok(!JSON.stringify(await response.json()).includes("secret-ui-key"));
    for (const baseUrl of ["file:///etc/passwd", "javascript:alert(1)"]) {
      assert.equal((await post("/api/decision", { request, scenario: simulated, provider: "compatible", baseUrl })).status, 400);
    }
  });
});

test("MCP servers outside the Playground reject model overrides", async () => {
  const server = createMcpServer(() => runtimeAt(new Date().toISOString()), ask);
  const client = new Client({ name: "external", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    for (const extra of [{ apiKey: "k" }, { model: "m" }, { baseUrl: "https://example.test" }]) {
      const result = await client.callTool({ name: "recon_advise", arguments: { request, ...extra } }).catch(() => ({ isError: true }));
      assert.equal(result.isError, true);
    }
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
});

test("POST /api/models lists models, hides keys on failure and rejects unsafe base URLs", async () => {
  const calls: unknown[] = [];
  await withServer({
    fetchModels: async (provider: string, options: unknown) => {
      calls.push([provider, options]);
      return (options as { apiKey?: string }).apiKey === "bad" ? { failure: "invalid_credentials" as const } : { models: [{ id: "m1", label: "M1" }] };
    },
  }, async (_, post) => {
    const ok = await post("/api/models", { provider: "gemini", apiKey: "good-key" });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { models: [{ id: "m1", label: "M1" }] });
    assert.deepEqual(calls[0], ["gemini", { apiKey: "good-key" }]);
    const failed = await post("/api/models", { provider: "gemini", apiKey: "bad" });
    assert.equal(failed.status, 502);
    const text = await failed.text();
    assert.ok(!text.includes("bad\""));
    assert.equal(JSON.parse(text).failure, "invalid_credentials");
    assert.equal((await post("/api/models", { provider: "compatible", baseUrl: "file:///etc/passwd" })).status, 400);
    assert.equal((await post("/api/models", { provider: "codex" })).status, 400);
    assert.equal((await post("/api/models", { provider: "gemini", extra: 1 })).status, 400);
  });
});
