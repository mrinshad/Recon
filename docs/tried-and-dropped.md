# What I tried and what I dropped

Numbers marked *earlier record* come from runs of earlier designs. Their notes and raw data are kept in the maintainer's local archive, not in this repository, so you cannot check them here. They are single runs, not benchmarks. Everything else links to a file you can inspect.

## Where it started

The first design gave the model three jobs: classify the request, choose which policies applied, and decide how each applied. Code checked a few things afterwards.

*Earlier record:*

| Run | Ordinary assistant | Assistant with the policy pasted in | Recon, first design |
|---|---|---|---|
| 12 requests, decisions correct | 4 | 9 | 11 |
| 7 held-out requests, decisions correct | 6 | 7 | 7 |

Both used `gpt-6.2-sol`, with one Friday policy. In the first run only Recon was given the clock and approval state. The second row matters: **with the same facts, pasting the policy into the model tied Recon on decisions.** A small policy does not need Recon to be read correctly. The case for Recon is elsewhere: facts such as the day and approvals that the request cannot override, and a result you can trace.

With more policies, the model's choices were where it failed. In a last check of five live requests, the model settled a conflict between two policies itself without flagging it, and raised a data-destination question about a customer deletion, both after prompt fixes. In a 24-request manual session it missed 2 of 21 expected policies in a large request.

## Adopted

| Decision | Instead of | Why | Evidence |
|---|---|---|---|
| Model extracts facts, code decides | Model selects and applies policies | Selection, exceptions and conflicts become testable code. Cost: a fact the model misreads is invisible. | [evaluate.ts](../src/engine/evaluate.ts), [evaluation.md](evaluation.md). The pattern follows ideas in ToolGuard [1] and PolicyGuard [2]; their results are not Recon's. |
| [CEL](https://cel.dev) for rules | A custom evaluator, JSON rule libraries, Z3, OPA, Cedar | Small, typed, no side effects, and a missing fact can stay "unknown". The others were judged heavier than these conditions need, or without unknown handling, and Cedar's forbid-overrides-permit is a precedence Northwind never wrote. A design judgement, not a benchmark. | [cel.ts](../src/engine/cel.ts) |
| JSON rule files beside the Markdown | YAML blocks inside the Markdown | No extra dependency. The cost is that authors edit two files. | [policies.md](policies.md) |
| `typed` handling of omitted facts | `closed` (omitted is false), `open` (omitted is unknown) | `closed` drops actions silently. `open` asks too many questions. | [strategies.txt](../eval/results/strategies.txt), under assumed fault rates |
| Quote required for every true fact | Trusting extracted values | A fabricated fact becomes unknown. A real quote read wrongly still passes. | [extract.ts](../src/engine/extract.ts) |
| Claims kept apart from records | Believing "on-call already approved" | A statement is not an approval. | [bind.ts](../src/engine/bind.ts), [tests](../test/assess.test.ts) |
| Review stamp on each rule | Running whatever is on disk | Editing text or rule stops the rule until reviewed again. It is a hash, not a signature. | [rules.ts](../src/engine/rules.ts) |
| A Friday named in the request counts | Trusting only the server clock | *Earlier record:* a hotfix "on Friday", asked on a Saturday, got no sign-off requirement. A stated day can add the requirement, never remove it. | [rule file](../knowledge/northwind/northwind.rules.json) |
| MCP server | A plugin per assistant | One tool that existing assistants can call. Cost: Recon depends on them calling it. | [server.ts](../src/server.ts) |
| shadcn/ui | beUI Pro, which the brief asks for | *Earlier record:* the component source was marked as locked, and access to it was never verified. Not claimed equivalent. | [SUBMISSION.md](SUBMISSION.md#deviations) |

## Dropped

- **Policy text in the model prompt.** The prompt now carries questions only, so the model cannot argue about policies. It grows with the number of questions.
- **Model-written advice.** All wording comes from policy files, so it cannot drift from the decision. The cost is that it reads stiffer.
- **A ranking between policies.** Recon reports a conflict and leaves it to the policy owners.

## Deferred

| Idea | Why not yet | What would justify it |
|---|---|---|
| `screened` strategy: the model must answer every gating question | Fewer silent misses in simulation, more questions and output | Live data on how often facts are omitted |
| Retrieval or a vector database | No measurement showed it would help a catalogue this small, and every executable rule is checked anyway | A catalogue whose questions no longer fit one prompt |
| Model-drafted rules with human review, as in ToolGuard [1] | Rules are hand-written; authoring cost was never measured | Policy owners finding authoring too slow |
| A second model call to repair or verify extraction | Doubles calls, with no evidence yet that it helps | Measured misreads on a held-out set |
| Real approval, identity and CI integration | Needs real systems | Any use beyond demonstration |
| Safety and Behaviour layers | One layer done well was the aim | An evaluation for each |

## References

1. Zwerdling et al. "Towards Enforcing Company Policy Adherence in Agentic Workflows." EMNLP 2025 Industry Track. https://aclanthology.org/2025.emnlp-industry.41
2. Malik, Singh and Azad. "PolicyGuard: From Organizational Policies to Neuro-Symbolic Compliance Review Engines." arXiv:2606.32004, 2026. https://arxiv.org/abs/2606.32004
