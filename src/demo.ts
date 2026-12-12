import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("./server.js", import.meta.url))],
  env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
});
const client = new Client({ name: "recon-demo", version: "1.0.0" });
try {
  await client.connect(transport);
  for (const [name, args] of [
    ["recon_advise", { request: "I've fixed the authentication bug. How do I release this fix?" }],
    ["recon_simulate_release", { environment: "production", releaseId: "demo-build" }],
  ] as const) {
    const result = await client.callTool({ name, arguments: args });
    console.log(JSON.stringify({ tool: name, result: result.structuredContent ?? result.content }, null, 2));
    if (result.isError || (result.structuredContent as { trace?: { failure?: string } } | undefined)?.trace?.failure) process.exitCode = 1;
  }
} finally {
  await client.close();
}
