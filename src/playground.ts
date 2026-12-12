import { loadServerEnv } from "./env.js";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { runtimeContext } from "./assess.js";
import { createServer as createMcpServer, type AskModel } from "./server.js";
import { decisionSchema, simulationSchema, progressStage, type ProgressStage } from "./result.js";
import { requestSchema, scenario } from "./scenario.js";
import { ask, providerOptions } from "./providers.js";
import { listModels } from "./model-list.js";
import { overridesSchema, providerSchema } from "./provider-options.js";
import { z } from "zod";

const modelsRequest = z.strictObject({ provider: providerSchema, apiKey: overridesSchema.shape.apiKey, baseUrl: overridesSchema.shape.baseUrl });

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new HttpError(415, "Send an application/json request.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 32_768) {
      req.resume();
      throw new HttpError(413, "Request is too large.");
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new HttpError(400, "Request body contains invalid JSON."); }
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

export function createPlayground({
  askModel = ask as AskModel, fetchModels = listModels, getRuntime = runtimeContext,
  createMcp = () => createMcpServer(getRuntime, askModel, { allowFixtures: true }),
} = {}) {
  const client = new Client({ name: "recon-playground", version: "1.0.0" });
  const mcp = createMcp();
  let connection: Promise<void> | undefined;
  let closed = false;

  function connect() {
    if (closed) throw new HttpError(503, "The Playground is shutting down.");
    connection ??= (async () => {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
    })().catch(async () => {
      await Promise.allSettled([client.close(), mcp.close()]);
      connection = undefined;
      throw new HttpError(503, "Could not connect to Recon over MCP.");
    });
    return connection;
  }

  async function callTool(name: string, args: Record<string, unknown>, progress?: (stage: ProgressStage) => void) {
    await connect();
    let result;
    try {
      result = await client.callTool({ name, arguments: args }, undefined, {
        timeout: 45_000,
        ...(progress && { onprogress: (event: { message?: string | undefined }) => {
          const stage = progressStage.safeParse(event.message);
          if (stage.success) progress(stage.data);
        } }),
      });
    } catch {
      throw new HttpError(502, "Recon could not complete the MCP request.");
    }
    if (result.isError) throw new HttpError(502, "Recon rejected the MCP request.");
    const schema = name === "recon_advise" ? decisionSchema : simulationSchema;
    const parsed = schema.safeParse(result.structuredContent);
    if (!parsed.success) throw new HttpError(502, "Recon returned an incomplete or invalid MCP result.");
    return parsed.data;
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    let streaming = false;
    function writeEvent(event: object) {
      if (!res.destroyed) res.write(JSON.stringify(event) + "\n");
    }
    try {
      const address = server.address();
      const port = typeof address === "object" ? address?.port : undefined;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!req.headers.host || !hosts.includes(req.headers.host)) throw new HttpError(403, "Use the localhost Playground address.");
      if ((req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) ||
          req.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "This endpoint accepts same-origin requests.");
      const path = req.url?.split("?")[0];
      if (req.method === "GET") {
        if (path === "/api/providers") return json(res, 200, providerOptions());
        if (path === "/" || (path && /^\/assets\/[\w.-]+\.(js|css)$/.test(path))) {
          const asset = path === "/" ? "index.html" : path.slice(1);
          try {
            const file = await readFile(new URL(`../web/${asset}`, import.meta.url));
            const type = asset.endsWith(".css") ? "text/css" : asset.endsWith(".js") ? "text/javascript" : "text/html";
            res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` });
            return res.end(file);
          } catch {
            throw new HttpError(404, "Playground assets unavailable. Run npm run build.");
          }
        }
      }
      if (req.method !== "POST" || !["/api/decision", "/api/simulate", "/api/models"].includes(path ?? "")) {
        throw new HttpError(404, "Endpoint unavailable.");
      }

      const input = await body(req);
      if (path === "/api/models") {
        const parsed = modelsRequest.safeParse(input);
        if (!parsed.success || parsed.data.provider === "codex") throw new HttpError(400, "Choose a provider that lists models and a valid base URL.");
        const { provider, ...options } = parsed.data;
        const result = await fetchModels(provider, options);
        if ("models" in result) return json(res, 200, result);
        return json(res, 502, { error: "Could not list models for this provider.", failure: result.failure });
      }
      if (path === "/api/simulate") {
        const parsed = scenario.safeParse(input);
        if (!parsed.success) throw new HttpError(400, "Choose a valid release scenario.");
        const decision = await callTool("recon_simulate_release", {
          environment: parsed.data.environment, releaseId: "playground-build",
          ...(parsed.data.mode === "simulation" && { fixture: parsed.data }),
        });
        return json(res, 200, decision);
      }
      const parsed = requestSchema.safeParse(input);
      if (!parsed.success) throw new HttpError(400, "Provide a valid scenario and a request up to 4,000 characters.");
      const { request, scenario: selected, provider, ...overrides } = parsed.data;
      streaming = path === "/api/decision" && req.headers.accept === "application/x-ndjson";
      const progress = (stage: ProgressStage) => writeEvent({ type: "progress", stage });
      if (streaming) {
        res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
        progress("connecting");
      }
      const decision = await callTool("recon_advise", {
        request, release: { id: "playground-build", environment: selected.environment },
        ...(provider && { provider }), ...overrides,
        ...(selected.mode === "simulation" && { fixture: selected }),
      }, streaming ? progress : undefined);
      if (res.destroyed) return;
      if (streaming) {
        writeEvent({ type: "result", result: decision });
        return res.end();
      }
      return json(res, 200, decision);
    } catch (error) {
      const message = error instanceof HttpError ? error.message : "Recon could not complete the request.";
      if (streaming) {
        writeEvent({ type: "error", message });
        return res.end();
      }
      return json(res, error instanceof HttpError ? error.status : 500, { error: message });
    }
  });
  server.on("close", () => {
    closed = true;
    void connection?.then(() => Promise.allSettled([client.close(), mcp.close()]), () => undefined);
  });
  return server;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], "file:").href) {
  loadServerEnv();
  runtimeContext();
  const port = Number(process.env.RECON_PORT ?? "4173");
  const server = createPlayground();
  server.listen(port, "127.0.0.1", () => {
    console.log(`Recon Playground at http://127.0.0.1:${port}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => server.close());
}
