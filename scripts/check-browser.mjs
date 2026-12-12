import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright";
import { createPlayground } from "../dist/src/playground.js";

const promptText = "Can I release a fix that changes authentication?";
const simulation = { mode: "simulation", example: "incident_transfer", day: "friday", environment: "production", approval: "missing" };
let failure;
let selectedProvider;
let selectedOverrides;
let waitForModel;
const fact = (name, value, quote) => ({ fact: name, value, quote });
const server = createPlayground({
  askModel: async (_system, _request, _schema, provider, overrides) => {
    selectedProvider = provider;
    selectedOverrides = overrides;
    await waitForModel;
    return {
      output: { actions: [{ label: "release fix", mode: "perform", topics: [], facts: [
        fact("releasing", "true", "release a fix"), fact("changes_auth", "true", "changes authentication")] }] },
      ...(failure && { failure }),
    };
  },
  getRuntime: () => ({ now: "2026-12-11T12:00:00Z", timeZone: "UTC", clockSource: "runtime", approvals: "no_integration" }),
});
server.listen(0, "127.0.0.1");
let browser;
try {
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.RECON_BROWSER_PATH });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  const prompt = page.getByRole("textbox");
  const ask = page.getByRole("button", { name: "Ask Recon" });
  assert.equal(await prompt.inputValue(), "");
  assert.equal(await page.getByRole("radio", { name: "Live" }).getAttribute("aria-checked"), "true");

  // Provider dialog: corrupt storage falls back to defaults, then a key and model are chosen and persisted.
  await page.evaluate(() => localStorage.setItem("recon.provider-settings", "{not json"));
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("dialog", { name: "AI provider" }).waitFor();
  await page.getByRole("combobox", { name: "Provider" }).click();
  await page.getByRole("option", { name: "Google Gemini" }).click();
  await page.getByLabel("API key", { exact: true }).fill("ui-test-key");
  await page.route("**/api/models", async route => {
    const sent = route.request().postDataJSON();
    assert.deepEqual(sent, { provider: "gemini", apiKey: "ui-test-key" });
    await route.fulfill({ json: { models: [{ id: "gem-a", label: "Gem A" }, { id: "gem-b", label: "Gem B" }] } });
  }, { times: 1 });
  await page.getByRole("button", { name: "Fetch models" }).click();
  await page.getByRole("combobox", { name: "Model" }).click();
  await page.getByRole("option", { name: "Gem B" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  assert.equal(await page.getByLabel("API key", { exact: true }).inputValue(), "ui-test-key");
  assert.equal(await page.getByLabel("API key", { exact: true }).getAttribute("type"), "password");
  assert.match(await page.getByRole("combobox", { name: "Model" }).innerText(), /gem-b/);

  // A saved model missing from the fetched list must be re-chosen before saving.
  await page.route("**/api/models", route => route.fulfill({ json: { models: [{ id: "gem-c", label: "Gem C" }] } }), { times: 1 });
  await page.getByRole("button", { name: "Fetch models" }).click();
  await page.getByText(/Choose a model from this key/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);

  // Switching provider while a fetch is in flight must not show the other provider's models.
  let releaseModels;
  const held = new Promise(resolve => { releaseModels = resolve; });
  await page.route("**/api/models", async route => { await held; await route.fulfill({ json: { models: [{ id: "late", label: "Late" }] } }); }, { times: 1 });
  await page.getByRole("button", { name: "Fetch models" }).click();
  await page.getByRole("combobox", { name: "Provider" }).click();
  await page.getByRole("option", { name: "Anthropic Claude" }).click();
  releaseModels();
  await page.getByRole("combobox", { name: "Model" }).click({ trial: true }).catch(() => undefined);
  assert.equal(await page.getByText("Late").count(), 0);
  await page.getByRole("combobox", { name: "Provider" }).click();
  await page.getByRole("option", { name: "Google Gemini" }).click();
  await page.getByRole("combobox", { name: "Model" }).click();
  await page.getByRole("option", { name: "gem-b" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await prompt.fill(promptText);

  // Reproduce the incomplete response that originally crashed the result renderer.
  await page.route("**/api/decision", route => route.fulfill({ json: { decision: "approval_required" } }), { times: 1 });
  await ask.click();
  await page.getByRole("alert").filter({ hasText: /incomplete response/ }).waitFor();
  assert.equal(await prompt.inputValue(), promptText);
  assert.equal(await ask.isEnabled(), true);

  await page.route("**/api/decision", route => route.fulfill({ status: 429, body: "Too many requests" }), { times: 1 });
  await ask.click();
  await page.getByRole("alert").filter({ hasText: /Too many requests/ }).waitFor();
  assert.equal(await prompt.inputValue(), promptText);
  assert.equal(await ask.isEnabled(), true);

  for (const [kind, text] of [
    ["missing_credentials", "Provider credentials or settings are missing"],
    ["timeout", "Model timed out"],
    ["provider_failure", "The model provider could not complete the request"],
    ["rate_limit", "API rate limit reached"],
  ]) {
    failure = kind;
    await ask.click();
    await page.getByText(text, { exact: true }).waitFor();
    if (kind === "rate_limit") await page.getByText(/provider returned HTTP 429/).waitFor();
    assert.equal(await prompt.inputValue(), promptText);
    assert.equal(await ask.isEnabled(), true);
  }

  failure = undefined;
  let finishModel;
  waitForModel = new Promise(resolve => { finishModel = resolve; });
  await ask.click();
  try {
    await page.getByRole("status").filter({ hasText: "Interpreting your request" }).waitFor();
    const progress = page.getByRole("button", { name: "Request progress" });
    await progress.click();
    assert.equal(await progress.getAttribute("aria-expanded"), "false");
    await progress.click();
    assert.equal(await progress.getAttribute("aria-expanded"), "true");
    assert.equal(await page.getByRole("button", { name: "Checking…" }).isEnabled(), false);
    assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), "67");
  } finally {
    finishModel();
    waitForModel = undefined;
  }
  await page.getByRole("heading", { name: "Approval required", exact: true }).waitFor();
  assert.equal(await page.getByRole("status").count(), 0);
  assert.equal(selectedProvider, "gemini");
  assert.deepEqual(selectedOverrides, { model: "gem-b", apiKey: "ui-test-key" });
  await page.getByRole("list", { name: "Policies" }).waitFor();
  await page.getByRole("button", { name: /FRIDAY-SIGNOFF/ }).click();
  await page.getByText(/Sign-off from whoever is on call: Required/).waitFor();
  await page.getByText(/Stated in the request: “release a fix”/).first().waitFor();
  await page.getByText(/No verified record/).first().waitFor();
  await page.getByRole("button", { name: /SECURITY-REVIEW/ }).click();
  await page.getByText(/Security review for this exact build and environment: Required/).waitFor();
  await page.getByRole("button", { name: "Execution details" }).click();
  await page.getByText(/Server clock/).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("radio", { name: "Simulation", exact: true }).click();
  await page.getByRole("combobox", { name: "Scenario" }).click();
  await page.getByRole("option", { name: "Emergency release + data transfer" }).click();
  await page.getByRole("button", { name: "Run simulation" }).click();
  await page.getByRole("heading", { name: "Simulation blocked" }).waitFor();
  await page.getByRole("button", { name: /INCIDENT-FRIDAY-EXCEPTION/ }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole("radio", { name: "Live", exact: true }).click();
  assert.equal(await prompt.inputValue(), promptText);
  assert.deepEqual(errors, []);
  console.log("Desktop and mobile browser checks passed, including malformed response recovery.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
