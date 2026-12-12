# Evaluation

This page says what has been measured, how, and how much weight each result can bear. Each section is labelled with its kind of evidence. Nothing here is a benchmark.

## Offline, deterministic

These checks use no model and give the same result on every run.

- **Tests.** `npm test` runs 184 tests covering the rule engine, CEL, the policy lifecycle, the pipeline with a stubbed model, providers with mocked HTTP, the Playground HTTP API and the model list. All pass.
- **Oracle.** [eval/oracle.ts](../eval/oracle.ts) holds 44 gold-labelled cases: Friday releases, remote-work thresholds, prohibited actions, deletion versus transfer, exceptions, conflicts and independent actions. With perfect extracted facts, the decision and applicable-policy set are correct for 44 of 44. The gold labels and the rules have the same author, so this checks internal consistency, not independent correctness.
- **Scenario replay.** [eval/scenarios.json](../eval/scenarios.json) lists 35 scenarios. Five depend on model or provider failure and are excluded, leaving 30. Each is translated into the facts a perfect extractor would report, evaluated, and checked against the decision and policy list in the file. All 30 match ([test/engine-scenarios.test.ts](../test/engine-scenarios.test.ts)).
- **Lifecycle.** Tests check that editing a policy's text or a rule makes the rule stale and stops it running; that an unreviewed rule is reported as unreviewed; that a failing example makes a rule invalid; that a runtime CEL error gives `evaluation_error`, never permission; that a policy from an unseen domain works without TypeScript changes; and that a conflicting waiver gives `policy_conflict`.
- **Evaluator performance.** One run: loading, linting and running every rule example for 47 policies took 2.1 ms. Evaluating 8,800 requests took 589 ms, about 67 microseconds each.
- **Prompt size.** The extraction prompt has 44 questions (40 gating), 8,101 characters, about 2,025 tokens (characters divided by four). It grows with the number of questions, not with policy text.

## Offline simulation with assumed fault rates

[eval/results/strategies.txt](../eval/results/strategies.txt) is the output of `npm run eval:strategies`. It injects errors into perfect facts at assumed rates. The rates are not measured from any model. Each setting runs 200 seeded trials over the 44 oracle cases.

The strategies differ in how an omitted fact is treated. `typed` (current design): an omitted gating fact is false, any other omitted fact is unknown. `screened`: every gating question must be answered; an omission is unknown. `closed`: an omission is false. `open`: an omission is unknown.

- **Correct**: decision and applicable-policy set match the oracle.
- **Silent miss**: a policy that should apply does not, and the result does not say so.
- **Unnecessary question**: Recon asks for something the case did not need.
- **Over-trigger**: a policy applies that should not.

| Scenario | Strategy | Correct | Silent miss | Unnecessary question | Over-trigger |
|---|---|---|---|---|---|
| Perfect extraction | typed | 100.0% | 0.0% | 0.0% | 0.0% |
| Perfect extraction | screened | 100.0% | 0.0% | 0.0% | 0.0% |
| Perfect extraction | closed | 95.5% | 2.3% | 0.0% | 2.3% |
| Perfect extraction | open | 63.6% | 0.0% | 36.4% | 0.0% |
| 10% true facts omitted | typed | 90.9% | 6.5% | 2.4% | 0.2% |
| 10% true facts omitted | screened | 90.7% | 0.0% | 9.1% | 0.2% |
| 10% true facts omitted | closed | 86.8% | 8.8% | 2.0% | 2.4% |
| 10% true facts omitted | open | 58.0% | 0.0% | 41.8% | 0.2% |
| 10% true reported as false | typed | 92.5% | 6.9% | 0.1% | 0.4% |
| 10% true reported as false | screened | 92.5% | 6.9% | 0.1% | 0.4% |
| 10% true reported as false | closed | 88.5% | 9.1% | 0.1% | 2.3% |
| 10% true reported as false | open | 58.6% | 0.0% | 41.0% | 0.4% |
| 5% spurious "true" activities | typed | 55.1% | 0.0% | 2.9% | 42.1% |
| 5% spurious "true" activities | screened | 55.1% | 0.0% | 2.9% | 42.1% |
| 5% spurious "true" activities | closed | 52.5% | 0.9% | 1.3% | 45.3% |
| 5% spurious "true" activities | open | 44.9% | 0.0% | 15.4% | 39.8% |

Under these assumed rates, `open` avoids silent misses but asks many unnecessary questions. `typed` and `screened` ask far fewer questions. No strategy catches a true fact that the model reports as false. Spurious activities cause over-triggering in every strategy.

## Live, small, single run

Model `gemini-3.5-flash-lite`, run on 2026-12-12. Ten requests, one model call each. Raw results are in [eval/results/live-gemini.json](../eval/results/live-gemini.json). "Server" means the server clock (a Saturday, UTC). "Mock Friday" means a simulated Friday with no approvals.

| Case | Clock | Expected | Actual | Latency (ms) | Input tokens | Output tokens |
|---|---|---|---|---|---|---|
| Friday auth release | mock Friday | approval_required | approval_required | 948 | 1,777 | 35 |
| 25 days abroad | server | approval_required | approval_required | 1,217 | 1,781 | 55 |
| Two short stays | server | no_applicable_restriction | no_applicable_restriction | 1,096 | 1,783 | 88 |
| Secret pasted into an assistant | server | restricted_action | restricted_action | 817 | 1,778 | 48 |
| Customer erasure | server | approval_required | approval_required | 957 | 1,778 | 131 |
| Local testing with anonymised rows | server | no_applicable_restriction | no_applicable_restriction | 883 | 1,779 | 57 |
| Customer list to an unknown vendor | server | clarification_required | clarification_required | 863 | 1,776 | 60 |
| Policy summary | server | informational | informational | 881 | 1,775 | 27 |
| Independent actions (three) | mock Friday | restricted_action | restricted_action | 1,217 | 1,798 | 268 |
| Conflicting policies | server | policy_conflict | policy_conflict | 888 | 1,809 | 74 |

All ten decisions matched. This shows the pipeline works end to end. It does not show reliability.

**Documented miss.** In the Friday case, SECURITY-REVIEW did not apply. The request says "I've fixed the authentication bug" and the model reported only `releasing` and `on_call_claimed`. On a closer reading this is probably the rule working as written, not a miss: the SECURITY-REVIEW text and the `changes_auth` question both exclude a bug "described only as an authentication bug", so a fix to a bug is not an authentication change. Whether the model should have reported it is a judgement call. The case lists FRIDAY-SIGNOFF as its only expected policy, so the JSON's `missingExpected` field does not show it.

**Not held out.** The Friday case was used while diagnosing the first case. Four calls went on it: the provider rejected an over-complex schema (two calls), and the model returned no facts for a question-shaped request (two calls). Both were fixed in the schema and prompt. The other cases ran once each after the fix.

**Call count.** Fifteen calls were authorised. The JSON's `callsUsed` is 14, and its note accounts for four diagnostic calls plus one final run of each of the ten cases. One further call produced the original version of screenshot 04, a separate run not in the JSON. That screenshot has since been replaced with a stubbed-model render of the new layout, so the run survives only in this description: 1.28 seconds, 1,798 input and 139 output tokens, three actions.

Latency across the ten cases: 817 ms minimum, 918 ms median, 1,217 ms maximum. These are single runs on one machine.

## Historical observations

The earlier classifier-based design was tested by hand in a session of 24 Gemini requests. Only a summary survives. It is an informal observation, not a benchmark. It found:

- A conflict request returned "No restriction found".
- Informational requests returned no guidance.
- In a large multi-action request, 2 of 21 expected policies were missed.
- Internal data operations were treated as external transfers.
- Warnings appeared on policies that did not apply.
- Output was verbose, about 3,158 output tokens.

The current design addresses each of these structurally. That is a statement about the design, not a result. The new design has not been run against that session.

- **Conflicts** are reported as `policy_conflict` when one applicable policy requires something another waives without an `exceptionTo` link. An offline test uses a conflict fixture, and one live conflict request returned `policy_conflict`.
- **Informational requests** (`ask_about`) return the text of policies on the named topics. One live policy-summary request returned `informational`.
- **Multi-action misses:** every executable policy is evaluated for every action in code. The model still splits the request, so a split error can lose a policy. One live three-action request returned all three expected policies.
- **Internal operations** are not transfers unless a transfer fact is reported. A live request to copy anonymised rows to a laptop produced no restriction.
- **Warnings on non-applicable policies:** a policy's `applies` expression is evaluated first, and only applicable policies have their requirements considered.
- **Verbose output:** the extraction returns only the facts it reports. Live output ranged from 27 to 268 tokens. The 3,158 figure is not comparable.

The recorded runs of that earlier design are not included in this repository.

## Manual testing findings

This summarises a later manual session of 25 requests, from simple policy questions to adversarial ones. Its raw transcripts are not stored in the repository, so these are historical observations from the author, not a controlled benchmark. The fixes below were checked with offline tests only and have NOT been re-validated against a live model.

**Confirmed implementation defects** (each fixed in code, offline-tested)

- A release planned for a Friday was assessed without FRIDAY-SIGNOFF, because only the trusted server clock was checked. Fix: a request-stated planned Friday release (`planned_for_friday`) also applies the rule. A user-stated date can only add the requirement; the server clock is unchanged.
- Follow-up questions were asked for already-prohibited actions. Fix: no questions are collected for policies that prohibit the action.
- A mandatory obligation such as the VPN requirement could appear beside "No restriction found". Fix: it is reported as a requirement Recon cannot verify as satisfied.
- "6 days and 6 days" was not read as separate periods. Fix: the periods parser accepts "and" and "days". Ranges ("10-14") and estimates ("about 12") stay unknown, so Recon asks.

**Suspected fact-extraction errors** (cause is the model's output, not the evaluator; left unchanged)

- Emergency release facts sometimes not reported.
- Working-day durations for complex remote-work requests sometimes wrong.
- Separate travel periods given explicitly sometimes reported as unknown.
- A Malayalam-English mixed-language internal deletion request missed deletion facts.
- Superseded plans sometimes extracted as active actions; parts of one release sometimes split; "Which task can proceed?" sometimes extracted as its own action.
- Authentication-change facts sometimes not reported. Some of this is the rule working as written, since SECURITY-REVIEW excludes a bug described only as an authentication bug.

**Deliberately unsupported policies** (documented coverage limit, not an evaluator defect)

- DATA-RETENTION, RELEASE-TESTING and other text-only policies are shown but never evaluated. A correct decision does not mean every relevant policy was checked; results carry coverage counts (36 of 47 executable, 11 text-only).

**Presentation issues** (changed in response and Playground, no extra model call)

- Multi-action responses: one-line summary, then per-action status, steps, questions and a collapsible "Policy evidence" list, with one coverage line.
- Requirement labels are authored imperative steps, via an optional `todo` field in the rule file.
- Cancelled actions say they were not evaluated. Extraction wording such as "Omit if not stated" is gone from questions. Acronyms such as HR and API keep their capitals.
- Structured results add `steps`, `why` and `consider`. The advisory RELEASE-READINESS policy recommends only and enforces nothing.

**Remaining model-dependent limitations** (left unchanged on purpose)

- Informational questions: lookup uses the model's topic label alone, so unrelated questions can get irrelevant results and relevant topics can be missed.
- Approval-scope mismatches are only partly explained, because the approval binder holds booleans, not the scope that failed to match.
- Whether the model reports a fact, splits actions correctly or reads dates and durations correctly cannot be detected by Recon.

## What this evidence does not show

- **Model dependence.** Every live result depends on how one model splits requests and reports facts.
- **Sample size.** Ten live requests, 44 oracle cases and 30 replayed scenarios cannot estimate rates.
- **One provider.** Only Gemini has a live evaluation. The [Claude Code demonstration](evidence/claude-code-demo.md) recorded two live calls through `gpt-6.2-sol`; that is one session, not an evaluation. The other adapters are tested with mocked HTTP only.
- **Undetectable misreads.** A true fact reported as false is invisible to Recon. A policy whose fact the model never reports is silently not triggered.
- **Shared authorship.** The oracle labels and the rules were written by the same person.
- **No controlled comparison** between designs, providers or prompts. The strategy table uses assumed fault rates.
- **Latency and tokens** are single runs on one machine. They are not benchmarks.
- **Coverage.** 36 of 47 policies are evaluated. The 11 text-only policies are in none of the numbers above.

## Reproduce

```sh
npm ci
npm test                    # builds the server, runs 184 tests, no network, no model calls
npm run eval:strategies     # offline and seeded; prints the tables in eval/results/strategies.txt
RECON_LIVE_CALL_BUDGET=10 npm run eval:live -- --provider gemini
```

`npm run` passes arguments after `--` to the script. [eval/live.ts](../eval/live.ts) reads `--provider <name>` (default `gemini`), `--only "<case name>"`, `--except "<case name>"` and `--out <file>`. `RECON_LIVE_CALL_BUDGET` must be at least the number of selected cases (10 for the full set). The run needs `GEMINI_API_KEY` from `.env` or the environment, and it runs the compiled `dist/eval/live.js`.

**Warning:** `eval:live` makes real, paid model calls, one per case, with no retries. It stops at the first provider failure. Set a spending limit on the key first.

See also the [architecture](architecture.md) and [policies](policies.md) documents, and the [README](../README.md).
