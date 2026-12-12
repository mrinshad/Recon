// Captures the README screenshots from the built Playground.
//   node scripts/screenshots.mjs          no model calls: Simulation fixtures, plus a multi-action request answered by a STUB model
//                                         that returns the extraction recorded from a live run (eval/results/live-gemini.json)
//   node scripts/screenshots.mjs --live   also one real request (one model call with the provider named by RECON_PROVIDER)
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { loadServerEnv } from "../dist/src/env.js";
import { createPlayground } from "../dist/src/playground.js";

loadServerEnv();
const live = process.argv.includes("--live");
const out = new URL("../docs/assets/", import.meta.url).pathname;
await mkdir(out, { recursive: true });
const multi = "Release build 88 to production, delete customer 40's records at their request, and paste my API token into an AI chat so it can debug the deploy.";
const fact = (name, quote) => ({ fact: name, value: "true", quote });
const stub = async () => ({ model: "stubbed model", output: { actions: [
  { label: "Release build 88 to production", mode: "perform", topics: [], facts: [fact("releasing", "Release build 88 to production")] },
  { label: "delete customer 40's records", mode: "perform", topics: [], facts: [fact("deletes_customer_data", "delete customer 40's records at their request")] },
  { label: "paste API token into an AI chat", mode: "perform", topics: [], facts: [fact("submits_secret_to_ai", "paste my API token into an AI chat")] },
] } });
const server = createPlayground(live ? {} : { askModel: stub });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch({ executablePath: process.env.RECON_BROWSER_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 860, height: 900 }, deviceScaleFactor: 2 });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const shot = async name => page.screenshot({ path: `${out}${name}.png`, fullPage: true });
  const open = async (...names) => { for (const name of names) await page.getByRole("button", { name }).first().click(); };

  await page.getByRole("textbox").fill("Can I deploy my fix this afternoon?");
  await shot("01-playground");

  await page.getByRole("radio", { name: "Simulation", exact: true }).click();
  await page.getByRole("button", { name: "Run simulation" }).click();
  await page.getByRole("heading", { name: "Simulation blocked" }).waitFor();
  await open(/FRIDAY-SIGNOFF/);
  await shot("02-friday-release");

  await page.getByRole("combobox", { name: "Scenario" }).click();
  await page.getByRole("option", { name: "Emergency release + data transfer" }).click();
  await page.getByRole("button", { name: "Run simulation" }).click();
  await page.getByRole("heading", { name: "Simulation blocked" }).waitFor();
  await open(/DATA-SHARING/, /INCIDENT-FRIDAY-EXCEPTION/);
  await shot("03-multi-policy");

  // Several independent actions. Without --live the model is a stub, so the page says so in its execution details.
  await page.getByRole("radio", { name: "Live", exact: true }).click();
  await page.getByRole("textbox").fill(multi);
  await page.getByRole("button", { name: "Ask Recon" }).click();
  await page.getByRole("button", { name: "Execution details" }).waitFor({ timeout: 45_000 });
  for (const evidence of await page.getByRole("button", { name: /Policy evidence/ }).all()) await evidence.click();
  await open("Execution details");
  await shot(live ? "05-live-multiple-actions" : "04-multiple-actions");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
