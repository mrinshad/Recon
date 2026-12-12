import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { complete } from "../src/codex.js";
import { z } from "zod";

const request = "I'm planning to work from Singapore for three weeks. Is that okay?";
const schema = z.strictObject({ actions: z.array(z.strictObject({ label: z.string(), mode: z.enum(["plan"]) })) });
const system = "Extract facts.";
const action = { actions: [{ label: "work abroad", mode: "plan" }] };
const answer = { type: "item.completed", item: { type: "agent_message", text: JSON.stringify(action) } };
const completeTurn = { type: "turn.completed", usage: { input_tokens: 8065, output_tokens: 79 } };

test("Codex accepts valid policy output with bookkeeping events and rejects actual or unknown activity", async () => {
  const folder = await mkdtemp(join(tmpdir(), "recon-codex-test-"));
  const previousPath = process.env.PATH;
  const executable = join(folder, "codex");
  process.env.PATH = [folder, previousPath ?? ""].join(delimiter);
  async function run(events: object[]) {
    const payload = events.map(event => JSON.stringify(event)).join("\n");
    await writeFile(executable, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(payload)});\n`, { mode: 0o700 });
    return complete(system, request, schema);
  }

  try {
    const good = await run([
      { type: "turn.started" },
      { type: "item.started", item: { type: "plan" } },
      { type: "item.updated", item: { type: "todo_list" } },
      { type: "item.completed", item: { type: "error", message: "Recoverable CLI diagnostic" } },
      answer, completeTurn,
    ]);
    assert.equal(good.failure, undefined);
    assert.deepEqual(good.output, action);
    assert.equal(good.usage?.input, 8065);

    for (const type of ["command_execution", "mcp_tool_call", "web_search", "unrecognized_activity"]) {
      const bad = await run([{ type: "item.updated", item: { type } }, answer, completeTurn]);
      assert.equal(bad.failure, "unexpected_tool_activity");
    }

    const missing = await run([{ type: "item.completed", item: { type: "error" } }, completeTurn]);
    assert.equal(missing.failure, "malformed_output");
    const failed = await run([answer, { type: "turn.failed" }, completeTurn]);
    assert.equal(failed.failure, "provider_failure");
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await rm(folder, { recursive: true, force: true });
  }
});
