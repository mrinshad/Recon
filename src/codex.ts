import { execFile } from "node:child_process";
import { performance } from "node:perf_hooks";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { type Completion, type ModelFailure } from "./completion.js";

const execute = promisify(execFile);
const usageSchema = z.object({
  input_tokens: z.number(), output_tokens: z.number(),
  cached_input_tokens: z.number().default(0), cache_write_input_tokens: z.number().default(0),
});

export type CodexMode = "legacy" | "lean";
const instructions = "Extract the requested facts from the supplied request text. Return the requested JSON directly. Do not plan, use tools, or inspect the workspace.";
const bookkeepingItems = new Set(["agent_message", "reasoning", "plan", "todo_list", "error"]);

export async function complete(system: string, request: string, schema: z.ZodType,
  mode: CodexMode = process.env.RECON_CODEX_MODE === "legacy" ? "legacy" : "lean", model = process.env.RECON_CODEX_MODEL || "gpt-6.2-sol", timeout = 45_000): Promise<Completion> {
  const prompt = `${system}\nUser request (JSON string): ${JSON.stringify(request)}`;
  const schemaJson = JSON.stringify(z.toJSONSchema(schema));
  const directory = await mkdtemp(join(tmpdir(), "recon-"));
  const schemaPath = join(directory, "response.json");
  const instructionsPath = join(directory, "instructions.md");
  try {
    await writeFile(schemaPath, schemaJson);
    if (mode === "lean") await writeFile(instructionsPath, instructions);
    const env = { ...process.env };
    for (const name of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "GEMINI_API_KEY", "ANTHROPIC_API_KEY",
      "RECON_COMPATIBLE_API_KEY", "CLAUDECODE"]) delete env[name];
    const started = performance.now();
    const run = execute("codex", [
      "--ask-for-approval", "never", "exec", "--ignore-user-config", "--skip-git-repo-check",
      "--sandbox", "read-only", "--ephemeral", "--model", model,
      "-c", 'model_reasoning_effort="low"',
      "-c", `developer_instructions=${JSON.stringify(instructions)}`,
      ...(mode === "lean" ? [
        "-c", `model_instructions_file=${JSON.stringify(instructionsPath)}`,
        "-c", 'web_search="disabled"', "--disable", "shell_tool", "--disable", "unified_exec",
        "--disable", "plugins", "--disable", "apps", "--disable", "multi_agent",
      ] : []),
      "--json", "--output-schema", schemaPath, "--", prompt,
    ], { cwd: directory, env, timeout, killSignal: "SIGKILL", maxBuffer: 512_000 });
    run.child.stdin?.on("error", () => {});
    run.child.stdin?.end();

    let pending = "";
    let turnStart: number | undefined;
    let turnEnd: number | undefined;
    let output: unknown;
    let usage: Completion["usage"];
    let failure: ModelFailure | undefined;
    function readEvent(line: string) {
      if (!line.trim()) return;
      try {
        const event = JSON.parse(line);
        if (event.type === "turn.started") turnStart = performance.now();
        if (event.type === "turn.failed") failure ??= "provider_failure";
        if (event.type === "item.started" || event.type === "item.updated" || event.type === "item.completed") {
          // Codex can emit internal plans or recoverable diagnostics alongside a valid turn.
          // A successful final response never overrides external or unrecognized activity.
          if (!bookkeepingItems.has(event.item?.type)) failure ??= "unexpected_tool_activity";
          if (event.type === "item.completed" && event.item.type === "agent_message") {
            try { output = JSON.parse(event.item.text); } catch { output = undefined; }
          }
        }
        if (event.type === "turn.completed") {
          turnEnd = performance.now();
          const tokens = usageSchema.safeParse(event.usage);
          if (tokens.success) usage = {
            input: tokens.data.input_tokens, output: tokens.data.output_tokens,
            cacheReadInput: tokens.data.cached_input_tokens, cacheWriteInput: tokens.data.cache_write_input_tokens,
          };
        }
      } catch {
        failure ??= "malformed_output";
      }
    }
    run.child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) readEvent(line);
    });
    try {
      await run;
      readEvent(pending);
      if (!turnEnd || output === undefined) failure ??= "malformed_output";
    } catch (error) {
      const processError = error as { code?: string; killed?: boolean; signal?: string };
      const timedOut = processError.killed && processError.signal === "SIGKILL" &&
        processError.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      failure ??= timedOut ? "timeout" : processError.code === "ENOENT" ? "missing_codex" : "provider_failure";
    }
    return {
      output, model, ...(usage && { usage }), ...(failure && { failure }),
      timing: {
        promptBytes: Buffer.byteLength(prompt),
        schemaBytes: Buffer.byteLength(schemaJson),
        processMs: Math.round(performance.now() - started),
        ...(turnStart !== undefined && { startupMs: Math.round(turnStart - started) }),
        ...(turnStart !== undefined && turnEnd !== undefined && { turnMs: Math.round(turnEnd - turnStart) }),
      },
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

