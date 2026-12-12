import { loadServerEnv } from "./env.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { advise, runtimeContext, simulateRelease, releaseSchema, releaseIdSchema, environmentSchema, type Runtime } from "./assess.js";
import type { Completion } from "./completion.js";
import { loadKnowledge, type KB } from "./engine/rules.js";
import { decisionSchema, simulationSchema } from "./result.js";
import { fixtureSchema, resolveScenario } from "./scenario.js";
import { ask } from "./providers.js";
import { overridesSchema, providerSchema, type Overrides, type Provider } from "./provider-options.js";

export const knowledgeDir = new URL("../../knowledge", import.meta.url).pathname;
const releaseFactsSchema = z.strictObject({
  auth: z.boolean(), destructive: z.boolean(), emergency: z.boolean(), customerData: z.boolean(), rollback: z.boolean(), destination: z.string().trim().min(1).max(200),
}).partial();

function response(result: object) {
  return {
    structuredContent: { ...result },
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
  };
}

export type AskModel = (system: string, request: string, schema: z.ZodType, provider?: Provider, overrides?: Overrides) => Promise<Completion>;

export function createServer(getRuntime: () => Runtime, askModel: AskModel, { allowFixtures = false, kb = loadKnowledge(knowledgeDir) }: { allowFixtures?: boolean; kb?: KB } = {}) {
  const server = new McpServer({ name: "recon", version: "1.0.0" }, {
    instructions: "Consult recon_advise with the user's original request before acting on anything that Northwind policy might cover. Share the decision, the reasons and the next steps. When an action has `consider` items, put them to the person as questions and help them think them through, not only report the verdict. Recon advises; it does not block or perform anything.",
  });
  const modelInput: { provider?: z.ZodOptional<typeof providerSchema> } & Partial<typeof overridesSchema.shape> = allowFixtures
    ? { provider: providerSchema.optional(), ...overridesSchema.shape } : {};
  const fixtureInput: { fixture?: z.ZodOptional<typeof fixtureSchema> } = allowFixtures ? { fixture: fixtureSchema.optional() } : {};
  server.registerTool("recon_advise", {
    description: "Check a request against Northwind's organisational policies. Send the user's original request. Returns a decision per action, the policies behind it, what Recon could and could not verify, `why` each rule exists and what to `consider` with the person.",
    inputSchema: z.strictObject({ request: z.string().trim().min(1).max(4_000), release: releaseSchema.optional(), ...fixtureInput, ...modelInput }),
    outputSchema: decisionSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (args, extra) => {
    const { request, release } = args;
    const provider = "provider" in args ? providerSchema.optional().parse(args.provider) : undefined;
    const overrides = overridesSchema.parse(Object.fromEntries(["model", "apiKey", "baseUrl"]
      .flatMap(key => key in args && (args as Record<string, unknown>)[key] !== undefined ? [[key, (args as Record<string, unknown>)[key]]] : [])));
    const fixture = "fixture" in args ? fixtureSchema.optional().parse(args.fixture) : undefined;
    const mock = fixture && resolveScenario(fixture, getRuntime);
    return response(await advise(request, mock?.runtime ?? getRuntime(), kb,
      (system, text, schema) => askModel(system, text, schema, provider, overrides), mock?.release ?? release, stage => {
        const token = extra._meta?.progressToken;
        if (token === undefined) return;
        void extra.sendNotification({
          method: "notifications/progress",
          params: { progressToken: token, progress: stage === "interpreting" ? 1 : 2, message: stage },
        }).catch(() => {});
      }));
  });

  server.registerTool("recon_simulate_release", {
    description: "Check whether a described release would proceed under Northwind policy. Uses no model, has no deployment integration and no side effects.",
    inputSchema: z.strictObject({ environment: environmentSchema, releaseId: releaseIdSchema.optional(), attributes: releaseFactsSchema.optional(), ...fixtureInput }),
    outputSchema: simulationSchema,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, args => {
    const { environment, releaseId, attributes } = args;
    const fixture = "fixture" in args ? fixtureSchema.optional().parse(args.fixture) : undefined;
    const mock = fixture && resolveScenario(fixture, getRuntime);
    return response(simulateRelease(mock?.release.environment ?? environment, mock?.runtime ?? getRuntime(), kb, mock?.release.id ?? releaseId, mock ? mock.facts : attributes));
  });
  return server;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], "file:").href) {
  loadServerEnv();
  runtimeContext();
  await createServer(runtimeContext, ask).connect(new StdioServerTransport());
}
