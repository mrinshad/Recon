# Writing policies

This guide is for people adding or changing policies. A policy has two parts: Markdown text that people read, and a JSON rule that the engine runs. A policy with text and no rule is shown to the reader and never checked. For how the engine uses rules, see [architecture.md](architecture.md).

## Where policies live

Policy text is any Markdown file under `knowledge/`. Each policy is a section headed by its ID, such as `## FRIDAY-SIGNOFF`. The text usually starts with `Mandatory.`, `Advisory.`, `Explicit exception.` or `Priority.`. If it does, the rule's `kind` must match, or the rule is invalid.

Rules live in any `*.rules.json` file under the same tree. Each file is one JSON object keyed by policy ID. The Northwind rules are in [`knowledge/northwind/northwind.rules.json`](../knowledge/northwind/northwind.rules.json).

## Rule fields

| Field | Required | Meaning |
| --- | --- | --- |
| `kind` | yes | `mandatory`, `advisory` or `exception`. |
| `topics` | no | Extra topic labels. The Markdown file name is a topic too. |
| `facts` | no | Named facts the rule uses. |
| `applies` | yes | CEL expression that returns a boolean. |
| `prohibits` | no | `{label, when}` items. A true `when` restricts the action. |
| `requires` | no | `{id, label, satisfied, claim, todo}` items. `satisfied` is a CEL expression or a fact name. `todo` is optional: the imperative step shown to the person when the requirement is missing ("Get sign-off from whoever is on call."). Without it, Recon says what is still needed. |
| `obligations` | no | Strings Recon cannot verify. They give a `warning` when the policy applies. |
| `exceptionTo` | exceptions | Policy IDs the exception applies to. |
| `waives` | exceptions | Requirement IDs the exception waives. |
| `examples` | yes | At least one test case, run when the catalogue loads. |
| `reviewed` | to run | `{by, hash}`, written by the review script. |

Each entry in `facts` has `type` (`bool`, `int`, `string` or `list<int>`), `source` (`request`, the default, or `trusted`), `ask` (request facts only, required), `activity` (see below) and `resolve` (trusted facts only: `{from: "context", key}`, `{from: "record", name, scope}` or `{from: "lookup", map, by}`).

## Worked example: a new policy

This adds a policy Northwind does not have yet. It is based on the expenses fixture in [`eval/fixtures/expenses/`](../eval/fixtures/expenses/), which has a tested rule. Put the text in a new file, such as `knowledge/northwind/expenses.md`:

```markdown
## EXPENSE-APPROVAL
Mandatory. Any single expense above 500 USD requires prior manager approval.
```

Then add the rule to `northwind.rules.json`. The fixture's rule, abbreviated:

```json
"EXPENSE-APPROVAL": {
  "kind": "mandatory",
  "topics": ["expenses"],
  "facts": {
    "incurs_expense": {"type": "bool", "source": "request", "activity": true, "ask": "Does the action spend company money?"},
    "expense_amounts": {"type": "list<int>", "source": "request", "ask": "What is each separate expense in USD? One number per expense."},
    "manager_approval": {"type": "bool", "source": "trusted", "resolve": {"from": "record", "name": "manager_approval", "scope": ["employee"]}}
  },
  "applies": "incurs_expense && expense_amounts.exists(a, a > 500)",
  "requires": [{"id": "manager_approval", "label": "Prior manager approval", "satisfied": "manager_approval"}],
  "examples": [{"name": "800 USD applies", "facts": {"incurs_expense": true, "expense_amounts": [800]}, "expect": {"applies": true}}]
}
```

The fixture also has examples for two 300 USD expenses (does not apply) and an unstated amount (unknown). Copy them too.

Then stamp:

```sh
npm run build:server
npm run rules:review -- knowledge "Your Name" EXPENSE-APPROVAL
```

The script prints the file it changed, for example `knowledge/northwind/northwind.rules.json: stamped 1`. Restart the server, because the catalogue loads at startup. In Live mode there are no approval records, so a request that spends over 500 USD shows `approval_required`. That is the correct result.

## Review and stamps

`scripts/review-rules.ts` takes `<dir> <reviewer> [POLICY-ID ...]` and writes `reviewed: {by, hash}` into each named rule. The hash covers the policy text and the rule JSON, so any edit to either makes the stamp stale. It is a content hash, not a signature.

Two pitfalls. `<dir>` must be the folder that holds the rule: an ID not found there is ignored, and the script prints `stamped 0`. The fixture's rule is in `eval/fixtures/expenses`, so use that path, not `knowledge`. Also, with no IDs the script stamps every rule in the folder, so always name the IDs you read. It rewrites each rules file with one-space indentation, so expect formatting noise in the diff.

## Statuses

- `executable`: the rule parses, its expressions lint, all examples pass, and the stamp matches the current text and rule.
- `text-only`: no rule has this ID.
- `unreviewed`: a rule exists without a `reviewed` field.
- `stale`: the stamp does not match, because the text or the rule changed after review. Stale rules never run. If a stale policy defines a fact that other rules use, those rules become invalid as well.
- `invalid`: the rule fails the schema, its prefix contradicts its `kind`, an expression does not lint or does not return a boolean, a fact is undefined or defined differently by two rules, an example fails, or a `waives` or `exceptionTo` names nothing valid. A `Priority.` policy cannot have a rule, because `priority` is not a rule kind.

Some problems leave the status alone. A rules file that is not valid JSON makes its rules unreadable, so those policies become text-only. A rule with no policy text, and a repeated rule ID, go only into `kb.problems`. The repeated definition is ignored.

## Examples

Examples run at load time with the `typed` strategy. Each gives `facts` (and optionally `trusted`) and expects `applies` to be `true`, `false` or `"unknown"`. A mismatch makes the rule invalid. `expect.missing` is checked only when the result is unknown. Write one example per branch: the normal case, the boundary, and a missing fact.

## Writing `ask` questions

Questions are shown to the person when Recon needs an answer, so write them as questions to a person, not as instructions to the extractor.

The model answers each question from the request text alone. Ask about the action or about what the request says: "Does the action spend company money?", "Does the request say the on-call person has signed off?". Do not ask for a compliance judgement such as "Is this expense allowed?". A judgement cannot be checked against the words.

Ask one fact per question, and use the answer type that matches the fact. A true answer needs a quote from the request, or it becomes unknown.

## When to mark `activity: true`

Mark a boolean fact as `activity` when it says whether the action happens at all, such as `releasing` or `incurs_expense`. An omitted activity fact means "not happening". Do not mark a detail such as an amount or a destination. If the request does not state it, Recon should ask. Activity marks apply only to `bool` facts.

## Exceptions

An exception waives named requirements of named policies. The real example is `INCIDENT-FRIDAY-EXCEPTION`, whose text is in [`incident-management.md`](../knowledge/northwind/incident-management.md):

```json
"INCIDENT-FRIDAY-EXCEPTION": {
  "kind": "exception",
  "exceptionTo": ["FRIDAY-SIGNOFF"],
  "waives": ["on_call"],
  "applies": "releasing && emergency",
  "requires": [{"id": "incident_commander", "label": "Verified incident commander approval for this build and environment", "satisfied": "incident_commander_approval"}]
}
```

The exception takes effect only if it applies and its own requirement is verified. It waives only `on_call`. Security review, backups and customer data restrictions are not in `waives`, so they are not waived. Its text should start with `Explicit exception.`. Lint rejects a `waives` ID that is not a requirement of the `exceptionTo` policies.

## Conflicts

A conflict appears when two applicable policies disagree and no exception links them. The fixture [`eval/fixtures/conflict/`](../eval/fixtures/conflict/) shows one. `TEMP-ASSIGNMENT-WAIVER` is mandatory and has `"waives": ["hr_approval"]`. `INTERNATIONAL-REMOTE-WORK` requires `hr_approval`. When both apply and HR approval is unverified, the result is `policy_conflict`.

The fixture is not self-contained. It refers to `works_abroad` and `hr_approval` from Northwind, so loaded alone it is `invalid`. Load it together with `knowledge/`, as the tests do.

## Text-only policies

Eleven Northwind policies are text-only: `AI-SERVICE-APPROVAL`, `AI-CODE-REVIEW`, `AI-AUTONOMOUS-ACTIONS`, `COMPANY-PRIORITIES`, `INCIDENT-WORK-PRIORITY`, `DATA-RETENTION`, `DATA-MINIMIZATION`, `RELEASE-TESTING`, `CAPACITY-PLANNING`, `REMOTE-WORK-PRACTICE` and `VULNERABILITY-HANDLING`. Six are mandatory. Each needs something Recon cannot observe or verify. `RELEASE-TESTING`, for example, needs test results for the exact build, and Recon has no source for them. The advisory ones are judgement. The two `Priority.` policies cannot have rules, because `priority` is not a rule kind.

Keep a policy text-only when its requirement needs a fact that neither a request nor a trusted record can supply, or when it is a judgement.

## What a rule cannot do

- Give one policy precedence over another. Recon reports conflicts and leaves the decision to the owners.
- Find contradictions in free text. Only `require` against `waive`, when both apply, is detected.
- Verify anything Recon has no record of. Live mode has no approval source.
- See a fact the model does not report. The policy does not trigger, and the result does not say so.
- Block an action. Decisions are advice.

## Checking your work

Run `npm test`. It builds the server and runs the suite with no model calls. The catalogue test in `test/engine-lifecycle.test.ts` asserts exact counts (36 executable, 11 text-only, nothing stale or invalid). Adding an executable policy changes those counts, so update them in the same change.

There is no CLI report of statuses. To list every status and reason, build the server and run this from the repository root:

```sh
node -e 'import("./dist/src/engine/rules.js").then(({loadKnowledge}) => { const kb = loadKnowledge("knowledge"); for (const e of kb.entries.values()) console.log(e.status, e.id, e.reasons.join("; ")); console.log("problems:", kb.problems) })'
```

Results carry a `coverage` object with counts per status, but not the names. Use the command above to find the policy.
