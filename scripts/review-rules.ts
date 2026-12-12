// Records that a person has reviewed the rule blocks: stamps each rule with a hash of its policy text and its rule JSON.
// Usage: node dist/scripts/review-rules.js <knowledge dir> <reviewer name> [POLICY-ID ...]   (no ids = every rule in the dir)
import { readFileSync, writeFileSync } from "node:fs";
import { readPolicies, reviewHash, ruleFiles } from "../src/engine/rules.js";

const [root, reviewer, ...only] = process.argv.slice(2);
if (!root || !reviewer) { console.error("usage: review-rules <knowledge dir> <reviewer> [POLICY-ID ...]"); process.exit(2); }
const text = new Map(readPolicies(root).map(source => [source.id, source.raw]));
for (const file of ruleFiles(root)) {
  const rules = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>;
  let stamped = 0;
  for (const [id, rule] of Object.entries(rules)) {
    if (only.length && !only.includes(id)) continue;
    const raw = text.get(id);
    if (raw === undefined) { console.error(`${id}: no policy text, not stamped`); continue; }
    rule.reviewed = { by: reviewer, hash: reviewHash(raw, rule) }; stamped++;
  }
  writeFileSync(file, `${JSON.stringify(rules, null, 1)}\n`);
  console.log(`${file}: stamped ${stamped}`);
}
