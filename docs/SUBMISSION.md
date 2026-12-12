# Submission note

This note maps the project to the original take-home brief at [yestackhq/take-home-assignment](https://github.com/yestackhq/take-home-assignment). The brief is the source of truth.

## What the brief asks

The brief describes Northwind, a software company of about 40 people, and Maya, who asked her AI assistant how to release a fix on a Friday afternoon. It asks for "Recon": a layer around the LLM, reached through an MCP server, made of Safety, Guardrails, Behaviour and the LLM. The candidate builds an MCP server, a harness around an LLM, one layer done well, and one simple UI screen. The deliverables are the idea (thinking, tried, dropped), the working piece, and what to do next.

## Requirements

| Requirement | Status | Notes |
|---|---|---|
| MCP server with a tool callable from Claude Code, Cursor or Claude Desktop | MET | `recon_advise` and `recon_simulate_release` over stdio. Tool listing checked with a real stdio MCP client. The Claude Code command is verified; the JSON config for Cursor and Claude Desktop was not tested in those apps. |
| Harness around an LLM | MET | One model call per request, wrapped by validation and deterministic evaluation. Five provider adapters; only Gemini has live results. |
| One layer done well, and how to approach the other two | MET | Guardrails is built. Safety and Behaviour are described below, not built. |
| One simple UI screen showing what Recon did and why | MET | Playground with Live and Simulation modes. The result card shows the decision, policies, facts and their sources. |
| beUI Pro components | DEVIATION | shadcn/ui is used instead. See Deviations. |
| Zustand for state | MET | Provider settings live in a Zustand store. |
| TanStack Query for API calls | MET | The Playground calls the server through TanStack Query. |
| Northwind pages, made up | MET | 47 policies in 10 Markdown files under `knowledge/northwind/`. |
| The idea: thinking, tried, dropped | MET | See [What I tried and what I dropped](tried-and-dropped.md). |
| Maya's Friday question caught and she is helped to think it through | MET, with limits | The result lists the next step, why the rule exists in Northwind's own words, and impact, verification and recovery questions from the RELEASE-READINESS policy. Catching it was recorded once with a live model ([evidence](evidence/claude-code-demo.md)). The current question wording, and the instruction to work through it with the person, are checked offline only. |
| What to do next | MET | See the sections on Safety, Behaviour and limitations. |

## Why Guardrails

Guardrails is the layer that can be made concrete and checked. A written policy becomes a deterministic decision with evidence. It addresses Maya's failure directly, because the assistant had never seen the written rule, and it works through MCP.

## Safety and Behaviour

**Safety** would screen text going into and out of the assistant: detecting secrets and personal data before text reaches a model, and checking responses. It would use deterministic detectors, placed before the extraction call and after the decision.

**Behaviour** would guide how the assistant helps: asking the person to explain the risk, returning checklists, adapting to role. Recon does not build it. What it has is narrower: the advisory `consider` text and one sentence in the MCP instructions asking the assistant to work through it. A Behaviour layer would need a feedback loop and an evaluation, which this repository does not have.

## Maya's scenario

In Simulation mode, the Friday release with no on-call sign-off returns `approval_required`, with the evidence shown ([screenshot](assets/02-friday-release.png)). The Playground labels this "Simulation blocked". That is the simulated verdict; nothing real is blocked. Simulation uses named fixtures with mock context and makes no model call.

In a model-backed run, the Friday case used a simulated Friday clock, because the server clock was a Saturday. It returned approval required, but it missed the security review policy because the model did not report the authentication fact. See the [evaluation page](evaluation.md).

In a later [Claude Code session](evidence/claude-code-demo.md), Maya's question was sent to Recon over MCP with the real runtime clock and `RECON_TIME_ZONE=America/Los_Angeles`, standing for Northwind's company time zone. It was Friday there and already Saturday in UTC, so the same request under the default zone would not have matched the Friday rule by clock. It returned approval required under FRIDAY-SIGNOFF. This was one session, not an evaluation.

## Using it from an external assistant

For Claude Code: `claude mcp add recon -- node /absolute/path/to/clone/dist/src/server.js`. The tool descriptions ask the assistant to call Recon before company-affecting tasks, and to work through the `consider` items with the person.

The boundary: Recon receives only the request text and optional release ID and environment that the assistant chooses to send. It does not see the code, the diff or the conversation. It does not control whether the assistant calls it or follows the answer, and it cannot intercept the assistant's other tools. Nothing blocks an action. There is no Git, CI or deployment integration.

## How this differs from giving the documents to an LLM

The model never sees the policy text and never decides compliance. Trusted facts such as the clock and approvals come from the server, and request text cannot supply them. Decisions and wording come from code and rules, so each can be audited. Exceptions and conflicts are explicit, and the result states its coverage. The cost is that fact extraction by the model can miss things, and only 36 of 47 policies are evaluated.

## Decided by code, and advisory

Nothing is enforced on the person or the assistant: every result is advice. What code decides, rather than the model: which executable policies apply, requirement checks against server-held records, exceptions, conflicts, ranking, unknown versus error, stale-rule detection, and the trusted/untrusted boundary.

Depends on the model: splitting the request into actions, reporting each fact, and choosing topics for informational requests.

Within a result: advisory policies produce guidance, obligations Recon cannot verify produce a warning, and text-only policies are never evaluated.

## Why this is still a foundation

The catalogue (47 policies, 36 executable) and the five provider adapters add breadth, not maturity. The policies are fictional, one author wrote both rules and expected results, only one provider has a live evaluation, and the parts a company would depend on are absent: identity and roles, a real approval source, enforcement at a CI or deployment boundary, and measured extraction accuracy.

## Deviations

The brief asks for beUI Pro components. This project uses shadcn/ui (Radix and Tailwind) instead. The beUI Pro component source was not available to use during development (per earlier project notes the entitlement could not be verified); shadcn/ui was substituted. Not claimed equivalent.

Recon also does not wrap or intercept the user's assistant. It advises through MCP when called, has no real deployment integration, and uses mock approvals in Simulation mode.

## Remaining limitations

- Live mode has no approval source, so requirements that need a verified record always show as missing.
- No registry of approved destinations exists.
- Only Gemini has a live evaluation.
- Conflict detection is structural only; other contradictions are invisible.
- A fact the model reports as false when it is true cannot be detected.
- Single user, local, loopback only. Playground keys are stored in browser `localStorage`.

See the [architecture](architecture.md) and [policies](policies.md) documents, and the [README](../README.md).
