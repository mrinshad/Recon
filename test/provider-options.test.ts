import assert from "node:assert/strict";
import test from "node:test";
import { parseStoredSettings } from "../src/provider-options.js";

test("stored provider settings fall back to defaults when invalid", () => {
  for (const raw of [null, "x", 5, { profiles: { gemini: { apiKey: 5 } } },
    { profiles: { gemini: { baseUrl: "javascript:alert(1)" } } }, { profiles: { unknown: {} } }]) {
    assert.deepEqual(parseStoredSettings(raw), { profiles: {} });
  }
  const valid = { provider: "gemini", profiles: { gemini: { apiKey: "k", model: "m" } } };
  assert.deepEqual(parseStoredSettings(valid), valid);
});
