# Architecture

This is the design reference for engineers changing Recon. For setup, see the [README](../README.md). For writing policies, see [policies.md](policies.md). For measured results, see [evaluation.md](evaluation.md).

Recon makes one model call per request. The model splits the request into actions and answers narrow questions about each one. Everything after that is deterministic: facts are checked, policies are evaluated as [CEL](https://cel.dev) expressions, and the result wording is generated from the rules. The model never sees policy text and never decides compliance.

## Module map

| Path | Role |
| --- | --- |
| `src/assess.ts` | Orchestrates one request: prompt, model call, validation, evaluation, summary. Also the runtime context (server clock, `RECON_TIME_ZONE`) and `simulateRelease`. |
| `src/engine/rules.ts` | Loads policy Markdown and `*.rules.json`, checks review stamps, lints to a fixed point, runs examples, assigns each policy a status. |
| `src/engine/cel.ts` | Wraps `@marcbachmann/cel-js`. Rejects `has()`, maps an unknown fact to `unknown` and every other failure to `error`. |
| `src/engine/bind.ts` | Binds request facts (missing-fact strategy) and trusted facts (weekday, approval records, lookups). |
| `src/engine/evaluate.ts` | Evaluates each executable policy per action, applies exceptions, finds conflicts, collects open questions, ranks the decision. |
| `src/engine/extract.ts` | Builds the extraction prompt from rule questions, defines the output schema, validates model output. |
| `src/engine/decisions.ts` | The decision list, most severe first. |
| `src/server.ts` | MCP server (`recon_advise`, `recon_simulate_release`). Run directly, it serves over stdio. |
| `src/playground.ts` | HTTP server on `127.0.0.1`. Serves the built UI and the `/api/*` routes. Calls the MCP server in-process. |
| `src/providers.ts` | Model adapters for `codex`, `openai`, `gemini`, `anthropic` and `compatible`. |
| `src/result.ts` | Zod result schemas. Imports only `zod` and `decisions.ts`, so the browser can import it. |
| `web/` | The Playground UI (React, Vite, Zustand, TanStack Query). |

## Pipeline

```mermaid
flowchart TD
    A["MCP call: recon_advise with request and optional release"] --> B["Build extraction prompt from rule questions"]
    B --> C["One model call through providers.ts"]
    C --> D["Validate output: known fact names, types, verbatim quotes"]
    D --> E["Bind request facts with the missing-fact strategy"]
    E --> F["Bind trusted facts: server clock, approval records, lookups"]
    F --> G["Evaluate every executable policy per action with CEL"]
    G --> H["Apply exceptions, find conflicts, collect open questions"]
    H --> I["Rank decision and generate wording from rules"]
    I --> J["Result with evidence, coverage and trace"]
```

## One request through MCP

```mermaid
sequenceDiagram
    participant Client as MCP client
    participant Server as server.ts
    participant Assess as assess.ts
    participant Model as providers.ts and model
    participant Engine as engine
    Client->>Server: tools/call recon_advise with request
    Server->>Assess: advise with request, runtime, catalogue, release
    Assess->>Model: extraction prompt and request text
    Model-->>Assess: actions with facts, quotes and topics
    Assess->>Engine: validateExtraction
    Assess->>Engine: evaluateRequest with trusted context
    Engine-->>Assess: decision, policies, conflicts, needs, coverage
    Assess-->>Server: result with generated wording
    Server-->>Client: structuredContent and text
```

A failed or malformed extraction returns `clarification_required` with `executionStatus` set to `failed`. It never falls through to a permissive decision.

## Trust boundary

Trusted, held by the server: policy files and review stamps, the clock and `RECON_TIME_ZONE`, approval records, lookup maps, the decision ranking and the wording. `validateExtraction` ignores any fact that is not a request fact, so the model cannot supply a trusted value.

Untrusted: the request text and everything the model returns. A value other than `false` needs a quote that appears verbatim in the request, or it becomes unknown. The quote shows the words exist, not that the reading is right.

Accepted over stdio MCP: `recon_advise` takes `request` and `release`. `recon_simulate_release` takes `environment`, `releaseId` and `attributes`. Both schemas are strict. Clocks, approval records and API keys cannot be passed over stdio.

Accepted only from the Playground HTTP API: `fixture` (Simulation scenarios), `provider`, `model`, `apiKey` and `baseUrl`. The Playground's in-process MCP server is created with `allowFixtures`. The stdio server is not.

`recon_simulate_release` makes no model call, but over stdio it is not a mock. It evaluates the described facts against the live clock with no approval records. Mock context (fixed clock, mock approvals, lookup maps) comes only from a fixture.

## Decision ranking

From most to least severe. The request decision is the most severe action decision.

1. `restricted_action`: an applicable mandatory policy has a true prohibition.
2. `evaluation_error`: something failed to evaluate. It outranks every permissive outcome, so an error never reads as permission.
3. `policy_conflict`: two applicable policies disagree (see below).
4. `approval_required`: an applicable mandatory requirement has no verified record.
5. `clarification_required`: a fact the decision depends on is unknown, or the model call failed.
6. `warning`: an applicable mandatory policy has an obligation Recon cannot verify.
7. `informational`: the action asks about a topic.
8. `no_applicable_restriction`: nothing above applied. This is not a claim of compliance.

## Unknown and error in CEL

CEL results are three-valued, and `cel.ts` separates two non-boolean outcomes:

- Unknown: a declared fact has no value. cel-js reports `unknown_variable`, and Recon returns `unknown` with the fact names. Unknown is not permission and not a prohibition. It becomes a question to the person. Logical operators are three-valued: `unknown && false` is `false`, `unknown || true` is `true`, and `unknown && true` stays unknown.
- Error: anything else, such as a type mismatch, a non-boolean result, or a runtime failure. It becomes `evaluation_error`.

`has()` is rejected at load time, because it would turn an unknown fact into `false`. Expressions must return a boolean, and this is checked before any request is evaluated.

## Missing-fact strategies

When a request does not mention a fact, the strategy decides what the evaluator sees. `bind.ts` defines four:

- `closed`: an omitted boolean is `false`.
- `open`: an omitted fact is unknown, so Recon asks about everything the request leaves out.
- `typed`: an omitted boolean is `false` only if the policy marked it `activity: true`. Other omitted facts are unknown.
- `screened`: every omitted fact is unknown, including activities. The model must answer every activity question.

Recon uses `typed`. Policy authors mark the facts that say whether an action happens at all. An omitted one means "not happening", while other details are asked about. `closed` silently drops actions the model did not mention. `open` asks more questions than people need. `screened` costs output tokens on every call. Offline comparisons are in [evaluation.md](evaluation.md).

## Exceptions and conflicts

Recon does not rank policies. It has no precedence order and never decides that one policy overrides another.

An exception takes effect only if it applies, its own requirements are verified, and no prohibition of its own is true. It then waives only the requirement IDs in `waives`, and only on the policies listed in `exceptionTo`. A waived requirement is reported as `waived` with the exception's ID. An exception that applies without being in force is reported as `available_unverified`, and waives nothing.

A conflict is a structural disagreement: a waiver applies, another applicable mandatory policy requires the same requirement, that requirement is unverified, and there is no `exceptionTo` link between them. The result is `policy_conflict`, with a note that Recon does not rank policies and the owners must confirm how the requirements apply together. Recon detects only `require` against `waive`. It does not detect contradictions in free text.

## How the extraction prompt is built

`extractionPrompt` in `extract.ts` writes one line per request fact: its name, the expected answer type, whether it is an activity fact, and the rule's `ask` question. It adds the topic list and a fixed instruction block. Policy text and policy IDs are not included. The prompt is about 8,000 characters, and it grows with the number of questions, not with the length of the policies.

Policy text is left out for two reasons. The model cannot choose or argue about policies, so it cannot drop one by omission. And the prompt stays small and stable. The cost is that the questions are the only thing the model sees, so they have to be objective. See [policies.md](policies.md#writing-ask-questions).

## Design trade-offs

- Gains: each decision traces to a rule, a fact and a source. The same facts give the same decision. A new policy needs no TypeScript change. Evaluation takes well under a millisecond, so the model call is the main cost.
- Costs: a model that reads a true fact as false gives no signal, and the policies that need that fact do not trigger. Rules take time to write and review.
- Coverage: 36 of 47 Northwind policies are executable. The other 11 are text-only. Six of those are mandatory, because Recon cannot observe what they require.
- Approvals: only records the server holds count. Live mode has none, so every requirement that needs a record is missing.
- The review stamp proves that someone ran the script on this exact text and rule. It does not prove who.

## What is enforced, what depends on the model, what is advisory

| Concern | Who decides | Notes |
| --- | --- | --- |
| Which executable policies apply to an action | Code | CEL over bound facts, per action |
| Requirements met by a verified record | Code | Live mode has no approval records |
| Prohibitions | Code | Evaluated only when the policy applies |
| Exceptions, conflicts, ranking | Code | Recon does not rank policies |
| Stale, unreviewed, invalid rules | Code | Stale rules never run |
| Unknown versus error | Code | Unknown asks a question, error blocks |
| Splitting the request into actions | Model | Code caps it at 12 actions |
| Each request fact (value and quote) | Model | A false reading is undetectable |
| Topic choice for `ask_about` | Model | Only topics from the list are accepted |
| Obligations | Advisory | Shown as a warning, not verified |
| Advisory policies | Advisory | Shown as recommendations |
| Text-only policies | Advisory | Shown as text, never evaluated |
| Whether the assistant calls Recon | Neither | Recon does not intercept other tools |
