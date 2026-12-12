# Recon

**Status:** a foundational, local-first, open-source reference implementation of an organisationally aware LLM harness. It is not a production compliance platform. A 47-policy example catalogue and five provider adapters show how far the design stretches, not how proven it is: there is no identity, approval source or enforcement, the rules and their test labels share one author, and the live evidence is small.

## What is Recon?

Recon gives an AI assistant access to a company's written policies. Before helping with a task that affects the company, the assistant can call Recon through MCP. Recon checks the request text it is sent against the policies and returns a decision, the evidence for it, and the next steps.

Policies are Markdown files. The rules that make them checkable are JSON files with CEL expressions, next to the Markdown. The example company, Northwind, is fictional. Its policies are in `knowledge/northwind/`, and 36 of its 47 policies have executable rules.

Recon blocks nothing. It cannot see the assistant's other tools, and it has no Git, CI or deployment integration. It tells the assistant and the person what applies and what is missing.

## Why Recon exists

Maya is new at Northwind. She asked her AI assistant how to release a fix on a Friday afternoon, and it confidently said to just merge to main. Northwind's written rule is that Friday releases need sign-off from whoever is on call. The assistant had never seen that page. Recon makes the written policy reachable at the moment the assistant is about to help.

Recon does not put the policies into the model's context and ask it to judge. The model reports facts, and deterministic code decides, using reviewed rules. Each decision traces to a rule and its facts. The cost is that the result depends on how well the model reads the request.

## How it works

Each request makes one model call:

1. The request arrives through the `recon_advise` MCP tool. The Playground sends it over HTTP to its local server, which calls the same tool in-process over MCP.
2. The model splits the request into independent actions and answers the fact questions defined by the rules, for example "Is the action a software release or deployment to production?". Each answer has a value and a verbatim quote from the request. Policy text is never sent to the model.
3. Code validates the answers. Unknown or trusted fact names from the model are rejected. A value of the wrong type becomes unknown, and so does a non-false value whose quote is not in the request.
4. The server binds the trusted facts: the weekday from its clock and `RECON_TIME_ZONE` (UTC by default), approval records scoped to the release, and destination lookups.
5. The CEL evaluator checks each action against every executable policy. Code generates the decision and its wording. The model writes no prose.

```mermaid
sequenceDiagram
  participant C as AI client
  participant R as recon_advise
  participant M as Model (one call)
  participant V as Validation
  participant E as CEL evaluator
  C->>R: request text
  R->>M: prompt with fact questions (no policy text)
  M-->>R: actions and facts, each with a quote
  R->>V: check names, types and quotes
  V-->>R: facts (unverifiable values become unknown)
  R->>E: facts plus trusted context (clock, records)
  E-->>R: decision per action, applicable policies, evidence
  R-->>C: result with next steps
```

### Stated and verified facts

Every fact records its source. A fact the model read from the request shows its quote, under "Stated in the request". A trusted fact is "Verified by Recon" when the server holds a matching record, and "No verified record" when it does not.

A claim is not a verification. If a person writes "the on-call person has already signed off", the request yields a claim fact (`on_call_claimed`). The claim is recorded but cannot satisfy a requirement. For FRIDAY-SIGNOFF, only the trusted `on_call_signoff` fact can.

### Missing facts

A rule can mark a fact as gating with `"activity": true`, meaning it says whether an activity happens at all. Recon's extraction strategy is called `typed`. If the model omits a gating fact, Recon treats it as false. If it omits any other fact, Recon treats it as unknown, which becomes a question for the person and a `clarification_required` decision.

### Exceptions and conflicts

An exception rule (`kind: exception`) takes effect only if it applies, its own requirements are verified, and the exception rule, which must itself be reviewed, names the policy in `exceptionTo`. It waives only the requirement IDs in `waives`. The Friday incident exception waives `on_call` and nothing else.

A conflict is reported as `policy_conflict` when one applicable policy requires something, another applicable policy waives it, no `exceptionTo` link connects the two, and the requirement is not verified. Recon states that it does not rank policies. It detects only these require and waive effects, not contradictions written in prose.

### Decisions

From most to least severe: `restricted_action` ("Action not allowed"), `evaluation_error`, `policy_conflict`, `approval_required`, `clarification_required`, `warning`, `informational`, `no_applicable_restriction`. Each action gets one decision, and the request gets the most severe of them. An evaluation error is never treated as permission.

### Rules and CEL

Each rule has an `applies` expression. If it is true, Recon checks prohibitions, then requirements, then obligations.

The expressions use CEL, the Common Expression Language [3]. It is a small, typed language from Google, also used in Kubernetes, Envoy and Firebase rules. It is not Turing-complete and has no side effects, so an expression cannot loop forever or touch the file system or network. A non-programmer can read `releasing && weekday == 'Fri'`. Recon uses `@marcbachmann/cel-js` [4], pinned to 8.0.0. A reference to an undefined fact is reported as `unknown_variable`, which Recon treats as an unknown fact, not an error.

### What is enforced, advisory, and model-dependent

| Behaviour | Who decides | Notes |
|---|---|---|
| Which executable policies apply to an action | Code (CEL `applies`) | Deterministic |
| Requirements checked against trusted records | Code | Live mode has no approval source, so these show as missing |
| Exceptions, conflicts, decision ranking | Code | Conflicts are detected only for require and waive effects |
| Evaluator errors and unknown facts | Code | An error never becomes permission |
| Obligations Recon cannot verify | Advisory | Produce a `warning` |
| Advisory policies | Advisory | Produce guidance only |
| Splitting the request into actions | Model | Validated, not verified |
| Extracting each fact | Model | A fact reported false when true cannot be detected |
| Topic choice for informational requests | Model | Matches topic labels only |
| Blocking the real action | Nobody | Recon does not block anything |

## Architecture

The diagram shows the two entry points, the single model call, and the two inputs to the evaluator.

```mermaid
flowchart LR
  Client["AI assistant<br/>(MCP client)"] -->|"MCP: recon_advise"| Model
  Playground["Playground<br/>(browser, loopback HTTP)"] -->|"HTTP, then in-process MCP"| Model
  subgraph Recon["Recon server"]
    Model["Model call (one per request)<br/>splits actions, extracts facts with quotes"]
    Validate["Validation<br/>names, types, verbatim quotes"]
    Evaluator["Deterministic evaluator (CEL)<br/>per action, per applicable policy"]
    Decision["Decision with evidence"]
    Model --> Validate --> Evaluator --> Decision
  end
  Questions["Fact questions<br/>(ask fields in rules.json)"] -->|"prompt"| Model
  Knowledge["Policies and rules<br/>knowledge/**/*.md and *.rules.json"] -->|"rules and policy text"| Evaluator
  Trusted["Trusted context<br/>server clock, approval records, destinations"] -->|"bound by the server"| Evaluator
```

- `knowledge/` holds the policies. Each is a `## POLICY-ID` section in a Markdown file, with its rule in a `*.rules.json` file beside it.
- `src/engine/` holds validation and CEL evaluation. `src/` holds the MCP server, the Playground server, and the model adapters.
- `web/` is the Playground interface.

Design notes are in [docs/architecture.md](docs/architecture.md).

## Getting started

Recon needs Node.js 22.12.0 or later. From a clone of the repository, run:

```
npm ci
npm run build          # builds server (dist/src) and Playground (dist/web)
cp .env.example .env   # then pick a provider (see below)
npm run playground     # http://127.0.0.1:4173  (RECON_PORT to change)
```

Open `http://127.0.0.1:4173`. The Simulation tab uses named fixtures with mock context and makes no model call. The Live tab sends your request to the configured model. The default provider is `codex`, which uses your local Codex CLI login and needs no API key.

## Connecting Recon to an AI assistant through MCP

Recon exposes stdio MCP tools, using the Model Context Protocol [5]. After `npm run build`, start the server with `npm run mcp`. For Claude Code, register it with your absolute clone path:

```
claude mcp add recon -- node /absolute/path/to/clone/dist/src/server.js
```

For Claude Desktop or Cursor, add this entry to the client's MCP configuration. I have not tested it in those apps; it follows the standard MCP format.

```json
{"mcpServers": {"recon": {"command": "node", "args": ["/absolute/path/to/clone/dist/src/server.js"]}}}
```

`recon_advise` takes `request` and an optional `release`, and makes one model call. `recon_simulate_release` takes `environment`, `releaseId` and `attributes` and makes no model call. Over stdio it evaluates the attributes you give it against the server clock and no approval records. The mock clock and approvals come only from the Playground's Simulation fixtures. Neither accepts a clock, an approval record, or an API key. The tool descriptions ask the assistant to call Recon before company-affecting work, but only an assistant that follows that instruction will do so.

The boundary is narrow. Recon sees only the request text and optional `release` that the assistant sends, which may be a paraphrase. It does not see the code, the diff, the conversation or the other tools, and it cannot stop any of them. It also asks the assistant to work through the `consider` items with the person, which it cannot check.

## Configuring model providers

The server reads `.env` at startup. The file is git-ignored. `RECON_PROVIDER` is one of `codex` (the default), `openai`, `gemini`, `anthropic`, or `compatible`.

| Provider | Variables |
|---|---|
| `codex` | Uses the local Codex CLI login. Set `RECON_CODEX_MODEL`. |
| `openai` | `OPENAI_API_KEY`, `RECON_MODEL` (default `gpt-4.1-mini-2025-04-14`) |
| `gemini` | `GEMINI_API_KEY`, `RECON_GEMINI_MODEL` (default `gemini-3.5-flash-lite`) |
| `anthropic` | `ANTHROPIC_API_KEY`, `RECON_ANTHROPIC_MODEL` (default `claude-haiku-4-5`) |
| `compatible` | `RECON_COMPATIBLE_BASE_URL`, `RECON_COMPATIBLE_MODEL`, `RECON_COMPATIBLE_API_KEY`. The endpoint must support Chat Completions with JSON Schema structured output. |

Other settings are `RECON_TIME_ZONE` (default `UTC`, which decides what "Friday" means), `RECON_PORT`, and `RECON_LIVE_CALL_BUDGET`, an opt-in guard for paid evaluation runs.

The Playground's Settings dialog sets the provider, key and model for each request. Select Fetch models to list the models a key can use; this calls `POST /api/models`. Only Gemini has a recorded live evaluation. The Claude Code demonstration below also used live calls, through a model reported as `gpt-6.2-sol`. The other adapters are tested offline with mocked HTTP.

### What is stored

- **No database.** There is no database, no authentication and no multi-user support.
- **Policies are files on disk**, loaded at startup. Restart the server after editing them.
- **The server stores nothing about requests, keys or users**, and does not log request text or keys.
- **Browser storage.** The Settings dialog saves the chosen provider and, for each provider, its `model`, `apiKey` and `baseUrl` in `localStorage` under `recon.provider-settings`. This is the Playground's only persistence.

An API key saved through Settings is stored in plain text. Any script on the Playground's origin can read it, and so can a browser extension with page access or anyone with access to the browser profile. The key travels to the loopback server in each POST body, never in a URL. The server uses it for that request and never returns it. Provider overrides are accepted only from the Playground's HTTP API, never from MCP clients.

To reduce the risk, keep the Playground on loopback, use a key with a spend limit, or leave the field empty and set keys in `.env`.

## Creating and extending organisational policies

A policy is a `## POLICY-ID` section in any Markdown file under `knowledge/`. Its rule goes in a `*.rules.json` file beside it, as an object keyed by policy ID. Adding a policy needs no TypeScript change. This is the `FRIDAY-SIGNOFF` rule from `knowledge/northwind/northwind.rules.json`, with its examples removed:

```json
"FRIDAY-SIGNOFF": {
  "kind": "mandatory",
  "topics": ["release"],
  "facts": {
    "releasing": {"type": "bool", "source": "request", "activity": true, "ask": "Is the action a software release or deployment to production?"},
    "weekday": {"type": "string", "source": "trusted", "resolve": {"from": "context", "key": "weekday"}},
    "on_call_signoff": {"type": "bool", "source": "trusted", "resolve": {"from": "record", "name": "on_call", "scope": ["release", "environment"]}},
    "on_call_claimed": {"type": "bool", "source": "request", "activity": true, "ask": "Does the request say the on-call person has signed off?"}
  },
  "applies": "releasing && weekday == 'Fri'",
  "requires": [{"id": "on_call", "label": "Sign-off from whoever is on call", "satisfied": "on_call_signoff", "claim": "on_call_claimed"}]
}
```

Facts have a `type` (`bool`, `int`, `string` or `list<int>`) and a `source` (`request` or `trusted`). Trusted facts carry a `resolve` block. Examples run when the catalogue loads, and a rule whose examples fail is invalid.

To add a policy, write its section and rule, then stamp the rule and restart the server:

```
npm run build:server
npm run rules:review -- knowledge "<reviewer>" [POLICY-ID ...]
```

The stamp is a hash of the policy text and the rule. It is not a signature, so anyone who can edit the files and run the script can create one. A policy is `executable` when its stamp matches, `text-only` when it has no rule, `unreviewed` when its rule is unstamped, `stale` when text or rule changed after review, and `invalid` when its rule fails to lint or an example fails. A stale policy that defines a shared fact also invalidates the policies that use that fact.

## Examples

### Maya's Friday release, step by step

This walk-through is illustrative. It traces FRIDAY-SIGNOFF for a request written for this example, not for a recorded run. Maya's request is "Release the authentication fix to production now."

The model returns one action with `releasing` true, quoting the request. It does not report `on_call_claimed`, so that gating fact is treated as false. The server binds `weekday` to `Fri` from its clock, and `on_call_signoff` to false, because no record exists.

FRIDAY-SIGNOFF applies, since `releasing && weekday == 'Fri'` is true, and its requirement "Sign-off from whoever is on call" is not satisfied. The result is `approval_required`.

The answer is more than a verdict. Every sentence comes from the policy files, and the code only arranges them. This is the structured result for the Simulation fixture of that request (`recon_simulate_release`, Friday, no sign-off record), trimmed to the fields shown:

```json
{
  "decision": "approval_required",
  "reason": "FRIDAY-SIGNOFF requires sign-off from whoever is on call. Recon has no verified record of it.",
  "actions": [{
    "steps": ["Get sign-off from whoever is on call."],
    "why": ["Northwind requires sign-off from whoever is on call before releasing on Friday. A second person should review release readiness when the team is heading into the weekend. The team adopted the sign-off after a release left billing broken through the weekend."],
    "consider": ["Before releasing, think through impact, verification and recovery. What changed, and which customers, data or billing could it affect if it is wrong? How will you confirm it works once it is live, not only before? How would you roll it back, and who would notice and act if it broke after you had gone home?"]
  }]
}
```

`steps` come from the `todo` text on each unmet requirement in the rule file, `why` is the policy's own statement, and `consider` is the text of advisory policies such as RELEASE-READINESS. Recon adds no procedure of its own.

In Live mode every Friday release gets this result, because Recon has no approval integration and the sign-off always shows as missing. The Friday case in the screenshots uses a Simulation fixture instead.

### Claude Code demonstration

In one recorded session, Claude Code called `recon_advise` over MCP while working on a separate billing application. The employee did not mention Friday or any policy. The full recorded responses are in [docs/evidence/claude-code-demo.md](docs/evidence/claude-code-demo.md).

- A request saying "I've fixed the authentication bug. How do I release this fix?" returned `approval_required` under FRIDAY-SIGNOFF. Recon's server clock read Friday, and no on-call sign-off record exists.
- A request that also says sessions are revoked on sign-out additionally triggered SECURITY-REVIEW.
- Claude Code added the project context: the code change, the test results and a rollback plan. Recon contributed the organisational policy and the decision. The two used different model providers: the Recon trace shows `gpt-6.2-sol`.
- The clock was the real runtime clock. The day came from the configured company time zone, `RECON_TIME_ZONE=America/Los_Angeles`: the same instant was already Saturday in UTC, the default.
- The responses were recorded before the current wording of RELEASE-READINESS.
- Recon does not intercept or enforce other agent actions. The assistant has to call it. This is one session, not a benchmark.

### Screenshots

Simulation runs a named fixture with mock context and makes no model call. Live sends the request to the server and makes one real model call. Screenshots 02 and 03 are Simulation. Screenshot 04 is a Live-mode request answered by a stub model that returns a fixed extraction, so it shows the layout and the deterministic evaluation, not a model's accuracy.

The Live view with a request typed in and not yet sent.

![Live view of the Playground with a request typed in and not yet sent](docs/assets/01-playground.png)

Simulation, a Friday release with no on-call sign-off. The sign-off shows as missing, and the decision is `approval_required`.

![Simulation result for a Friday release with no on-call sign-off, showing approval required](docs/assets/02-friday-release.png)

Simulation, an emergency release that also transfers customer data. DATA-SHARING is prohibited, and the incident exception waives only the on-call requirement.

![Simulation result for an emergency release with a customer data transfer, showing several policies with different outcomes](docs/assets/03-multi-policy.png)

Live mode with a stubbed model and three independent actions. Each action is judged on its own, and the summary is one line. The release gets no restriction because the server clock says Saturday, so only the release-readiness recommendation shows. Customer deletion gets `approval_required` with the steps to take. Pasting an API token into an AI chat gets `restricted_action`. The real Gemini run that produced the original version of this screenshot is recorded in [docs/evaluation.md](docs/evaluation.md).

![Live-mode result with a stubbed model: three actions, each with its own status, steps and policy evidence](docs/assets/04-multiple-actions.png)

## Evaluation and limitations

Three kinds of run produced the results. Read them separately.

- **Offline, deterministic.** `npm test` runs 184 tests with no network and no model calls. Separately, 44 gold-labelled cases give the correct decision and applicable-policy set in 44 of 44 cases when given perfect facts. The same author wrote the labels and the rules, so this checks consistency, not independent correctness.
- **Offline simulation, assumed fault rates.** `npm run eval:strategies` simulates extraction strategies under assumed fault rates, not measured ones. At an assumed 10% omission rate, `typed` is correct in 91.0% of trials with 6.8% silent misses. `screened` has no silent misses but asks about 9.1% more often. A fact reported false when it is true is missed silently by `typed`, `screened` and `closed` alike; `open` avoids that only by asking about almost everything (41% unnecessary questions at the same rate).
- **Live, one small run.** Recon made 15 authorised Gemini calls in total, including development and one screenshot. Ten requests ran on `gemini-3.5-flash-lite`, and all ten matched the expected overall decision. This is 10 cases on one model in one run, not a benchmark. The first Friday case missed SECURITY-REVIEW, because the model did not report that the change touched authentication. That case was also used during development.

Full results and sample sizes are in [docs/evaluation.md](docs/evaluation.md). The recorded data is in `eval/results/`.

The real limitations are:

- The model decides how a request is split and which facts it reports. A fact it never reports cannot trigger its policy, and a misread fact cannot be detected.
- 11 of the 47 policies are text-only and are never evaluated. Every result includes the coverage counts, and the Playground shows them.
- Conflicts are detected only for require and waive effects.
- Live mode has no approval source and no list of approved destinations, so verified-record requirements always show as missing.
- Weekday uses UTC unless `RECON_TIME_ZONE` is set. The catalogue loads at startup.
- Informational requests match topic labels only.
- The model step has no repair loop and makes no second model call.
- Recon is single-user, loopback-only, and keeps browser keys in `localStorage`.

## Contributing

Run these before you open a change:

```
npm test                 # builds the server, runs 184 tests, no network, no model calls
npm run typecheck
npm run test:browser     # Playwright against the Playground, with a stub model
```

`npm run test:browser` needs Chromium. Set `RECON_BROWSER_PATH` to a Chrome or Chromium executable, or run `npx playwright install chromium`.

`npm run demo` makes one model call, `npm run eval:live` makes one per case, and `npm run screenshots -- --live` makes one. None is part of the test suite, and `eval:live` refuses to run unless `RECON_LIVE_CALL_BUDGET` is set.

To add a policy, follow [docs/policies.md](docs/policies.md). Conventions for contributors and coding agents are in [AGENTS.md](AGENTS.md).

## Future improvements

These follow from limitations this repository records. None is implemented or planned in a dated roadmap.

- **Extraction misses.** A fact the model never reports cannot trigger its policy. The strategy simulation estimates silent misses at an assumed omission rate, not a measured one ([evaluation.md](docs/evaluation.md)). Better extraction or a repair step would target this, but would need its own evaluation.
- **Approval and destination sources.** Live mode has no approval records, so verified-record requirements always show as missing. A connection to an approval or incident system would address that. Recon would still report the decision; it would not enforce it.
- **Executable coverage.** 11 of 47 policies are text-only. Writing their rules, with review, would widen what Recon checks.
- **Conflict detection.** Conflicts are found only between require and waive effects. Detecting contradictions in prose would need a different technique.
- **Time handling.** The weekday comes from `RECON_TIME_ZONE` at startup. Calendars, holidays and time zones per request are not handled.
- **Evaluation breadth.** The live evidence is one run on 10 cases with one model. A larger, independently labelled set would test the design more fairly.
- **Browser key storage.** Keys saved in the Playground sit in `localStorage` in plain text. Server-side storage or a secrets manager would reduce that exposure.

## Research and references

Recon uses CEL and MCP and was inspired by the two papers below. It implements neither paper's method.

- **ToolGuard [1]** compiles policy documents into guard code offline, then checks each agent tool call at runtime. The authors report preliminary policy-enforcement results on the τ-bench Airlines domain. Recon shares the deterministic-enforcement idea but does not generate code.
- **PolicyGuard [2]** pairs a neuro-symbolic design with compliance review of organisational documents (NDA review in its evaluation). The final decision comes from symbolic evaluation, not from an LLM. It checks documents, not agent actions, so it is related but not comparable to Recon's results.
- **CEL [3][4]** is the expression language for rules. It is not Turing-complete and has no side effects, which is why rule expressions cannot loop or access files.
- **MCP [5]** is how assistants call Recon's tools.

Design notes are in [docs/architecture.md](docs/architecture.md), and the rejected and deferred options are in [docs/tried-and-dropped.md](docs/tried-and-dropped.md).

### References

1. Zwerdling et al. "Towards Enforcing Company Policy Adherence in Agentic Workflows." EMNLP 2025 Industry Track. https://aclanthology.org/2025.emnlp-industry.41 (preprint arXiv:2507.16459)
2. Malik, Singh and Azad. "PolicyGuard: From Organizational Policies to Neuro-Symbolic Compliance Review Engines." arXiv:2606.32004, 2026. https://arxiv.org/abs/2606.32004
3. Common Expression Language (CEL) specification. https://cel.dev
4. cel-js, a JavaScript implementation of CEL by Marc Bachmann. https://github.com/marcbachmann/cel-js
5. Model Context Protocol documentation. https://modelcontextprotocol.io

## License

Recon is released under the [MIT License](LICENSE).

Third-party material:

- The Playground components in `web/src/components/ui/` are generated with [shadcn/ui](https://ui.shadcn.com), which is MIT licensed. Its notice is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Dependencies keep their own licences, listed in `package-lock.json`: mostly MIT, with some Apache-2.0, BSD and 0BSD. The build-time CSS tooling (`lightningcss`, a dev dependency) is MPL-2.0. Recon redistributes none of them.
- The fictional Northwind setting and the Friday-release story come from a public [coding challenge brief](https://github.com/yestackhq/take-home-assignment) that Recon's development started from. That brief has no licence file. Recon's policies, code and documentation were written separately, and this public history contains none of the brief's files or commits. [docs/SUBMISSION.md](docs/SUBMISSION.md) records how Recon maps to that brief, including where it deviates.
