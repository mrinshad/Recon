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
| The idea: thinking, tried, dropped | PARTIAL | Exploration notes are kept outside this public release. No single write-up of ideas tried and dropped exists. |
| Maya's Friday question caught and she is helped to think it through | MET, offline | Caught in both modes. The result lists the next step, why the rule exists in Northwind's own words, and a rollback and verification prompt from the RELEASE-READINESS policy. All of it comes from the policy files, and Recon adds no procedure. Verified in tests and in Simulation, not with a live model. |
| What to do next | MET | See the sections on Safety, Behaviour and limitations. |

## Why Guardrails

Guardrails is the layer that can be made concrete and checked. A written policy becomes a deterministic decision with evidence. It addresses Maya's failure directly, because the assistant had never seen the written rule, and it works through MCP.

## Safety and Behaviour

**Safety** would screen text going into and out of the assistant: detecting secrets and personal data before text reaches a model, and checking responses. It would use deterministic detectors, placed before the extraction call and after the decision.

**Behaviour** would guide how the assistant helps: asking the person to explain the risk, returning checklists, adapting to role. It would reuse the MCP tool descriptions and the `next` steps Recon already returns. It needs a feedback loop and an evaluation, which this repository does not have.

## Maya's scenario

In Simulation mode, the Friday release with no on-call sign-off is blocked, with the evidence shown ([screenshot](assets/02-friday-release.png)). Simulation uses named fixtures with mock context and makes no model call.

In a model-backed run, the Friday case used a simulated Friday clock, because the server clock was a Saturday. It returned approval required, but it missed the security review policy because the model did not report the authentication fact. See the [evaluation page](evaluation.md).

## Using it from an external assistant

For Claude Code: `claude mcp add recon -- node /absolute/path/to/clone/dist/src/server.js`. The tool descriptions tell the assistant to call Recon before company-affecting tasks.

Recon does not control whether the assistant calls it, and it cannot intercept the assistant's other tools. Nothing blocks an action. There is no Git, CI or deployment integration.

## How this differs from giving the documents to an LLM

The model never sees the policy text and never decides compliance. Trusted facts such as the clock and approvals come from the server, and request text cannot supply them. Decisions and wording come from code and rules, so each can be audited. Exceptions and conflicts are explicit, and the result states its coverage. The cost is that fact extraction by the model can miss things, and only 35 of 46 policies are evaluated.

## Enforced and advisory

Enforced by code: which executable policies apply, requirement checks against server-held records, exceptions, conflicts, ranking, unknown versus error, stale-rule detection, and the trusted/untrusted boundary.

Depends on the model: splitting the request into actions, reporting each fact, and choosing topics for informational requests.

Advisory: advisory policies produce guidance, and obligations Recon cannot verify produce a warning.

## Deviations

The brief asks for beUI Pro components. This project uses shadcn/ui (Radix and Tailwind) instead. The beUI Pro component source was not available to use during development (per earlier project notes the entitlement could not be verified); shadcn/ui was substituted. Not claimed equivalent.

Recon also does not wrap or intercept the user's assistant. It advises through MCP when called, has no real deployment integration, and uses mock approvals in Simulation mode.

## Remaining limitations

- Live mode has no approval source, so requirements that need a verified record always show as missing.
- No registry of approved destinations exists.
- Only Gemini has been run live.
- Conflict detection is structural only; other contradictions are invisible.
- A fact the model reports as false when it is true cannot be detected.
- Single user, local, loopback only. Playground keys are stored in browser `localStorage`.

See the [architecture](architecture.md) and [policies](policies.md) documents, and the [README](../README.md).
