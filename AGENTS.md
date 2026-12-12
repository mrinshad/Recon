# Recon contributor guidance

Recon is a local-first reference implementation: a deterministic policy harness behind an MCP server and a loopback Playground. Read README.md before changing behaviour.

## Layout and stack

- `src/` holds the MCP server, the Playground server, the model adapters, and `src/engine/` (validation and CEL evaluation).
- `web/` is the Playground: shadcn/ui, Tailwind v4, Zustand, TanStack Query.
- Policies are `## POLICY-ID` sections in `knowledge/**/*.md`. Their rules are in `*.rules.json` next to them.

## Commands

- `npm ci`, then `npm test`. The suite is offline, with a stubbed model.
- `npm run typecheck`, and `npm run test:browser` for Playground changes.
- After any change to a policy text or its rule, run `npm run build:server && npm run rules:review -- knowledge "<name>" [IDS]`.
- `npm run eval:live`, `npm run demo` and `npm run screenshots -- --live` make paid model calls. Run them only with an explicit `RECON_LIVE_CALL_BUDGET` or the owner's authorisation, and never casually.

## Rules

- The model only extracts actions and facts. Decisions and wording come from the evaluator.
- Trusted facts (clock, approval records, destinations) come only from the server runtime. They never come from MCP inputs or model output.
- Keep one model call per request.
- Provider keys entered in the Playground travel only in POST bodies to the loopback server. Never log or return them, and never accept them as MCP inputs.
- Keep secrets out of files, logs and git.
- Keep the Playground loopback-only. Label simulation fixtures as mock. A permissive decision only describes the rule that was evaluated.
- Keep evaluation labels independent of prompt wording. Save measured results with their sample sizes.
- Prefer small dependencies.
- Never push without the owner's permission.
