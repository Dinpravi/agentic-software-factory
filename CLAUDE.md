# CLAUDE.md — PULS Software Factory

Guidance for AI agents (and humans) working on this repository.

## What this is

A reusable, ticket-driven software engineering automation system. Tickets go in
(`tickets/`), the factory works on target projects in an isolated workspace
(`workspace/`), and every run leaves an auditable record (`runs/`).

## Architecture

```
src/
  cli/        Entry point and command dispatch. Thin: parses argv, wires
              real adapters, prints output, sets the exit code.
              index.ts = process glue only; run.ts = testable logic.
  factory/    Core domain logic (config loading/validation, health checks).
              Pure where possible; no direct I/O. It talks to the outside
              world only through adapter ports.
    tickets/  Ticket pipeline, one responsibility per module:
              input.ts (accept raw text), parser.ts (text -> structure),
              id.ts (ID generation), validation.ts (schema checks),
              repository.ts (storage via FileStoragePort), ingest.ts
              (orchestrates the others). index.ts re-exports them.
    planner/  Requirement planner: port.ts (PlannerPort, the provider
              interface), service.ts (planTicket orchestration and
              readiness), input-validation.ts, plan-validation.ts,
              errors.ts, rule-based-provider.ts (deterministic provider).
  adapters/   Ports (interfaces) plus Node.js implementations:
              filesystem.ts (FileSystemPort for checks, FileStoragePort for
              reading/writing files), clock.ts, random.ts, runtime.ts,
              process.ts (ProcessRunnerPort: spawn without a shell, timeout,
              AbortSignal, output cap, SIGTERM then SIGKILL). fs-errors.ts
              holds Node-free helpers that core code may import.
    claude-code/  PlannerPort backed by the local Claude Code CLI:
              prompt.ts (system prompt, stdin prompt, PlanDraft JSON
              schema), response.ts (envelope parsing, failure
              classification), provider.ts (createClaudeCodePlanner,
              CLI arguments). It implements a port defined in
              factory/planner, so it imports that port's types (type-only).
  safety/     Guardrails: path containment, workspace isolation, secret
              redaction (redact.ts), and later command allowlists. Every
              write that comes from ticket or model input goes through here.
  types/      Shared type definitions only. No runtime code.
tests/        Vitest unit tests (`*.test.ts`), mirroring src modules.
  support/    Shared fakes: MemoryFileStorage (with failure injection via
              failOn), fixedClock, sequenceRandom, makeTicket,
              fakeProvider/makeDraft for planner tests, and
              FakeProcessRunner/claudeResult for process and Claude tests.
  setup/      no-io.ts guard (see conventions).
workspace/    Runtime: target project checkouts. Git-ignored contents.
tickets/      Stored tickets, one <id>.json per ticket. The JSON files are
              git-ignored (`tickets/T-*.json`); other files here stay tracked.
runs/         Runtime: run logs and artifacts. Git-ignored contents.
```

Dependency direction: `cli → factory → (adapters ports, safety, types)`.
`factory` must not import Node implementations from `adapters` directly; they
are injected by `cli`. `types` imports nothing.

## Commands

| Command                            | Purpose                                |
| ---------------------------------- | -------------------------------------- |
| `npm install`                      | Install dev dependencies               |
| `npm run typecheck`                | Strict type check of `src` and `tests` |
| `npm run build`                    | Compile `src` to `dist/`               |
| `npm test`                         | Run the Vitest suite once              |
| `npm run health`                   | Build, then run the health check       |
| `npm run check`                    | typecheck + build + test               |

Run `npm run check` before declaring any change complete, and report its real
output. Never claim tests pass without running them.

## Coding conventions

- TypeScript in strict mode (see `tsconfig.json`; includes
  `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`). Do not weaken it.
- ES modules (`"type": "module"`, `NodeNext`). Relative imports use the `.js`
  extension; use `import type` for type-only imports.
- Use Node built-ins via the `node:` prefix (`node:path`, `node:fs`).
- Keep functions small and pure; push I/O to the edges behind an adapter port.
- Return results (`Result<T, E>` in `src/types`) for expected failures;
  throw only for programmer errors or safety violations. Ports may throw like
  `node:fs` (errors with a `code`); the module that calls the port converts
  those into results.
- Anything non-deterministic (time, randomness, files) comes in through a
  port, so IDs, timestamps and storage are reproducible in tests.
- Ticket handling must never invent content: requirements are text copied
  from the ticket. When extraction is unreliable, flag it in
  `clarification` rather than guessing.
- Validate untrusted data (anything read from disk or supplied by a user)
  with the validation module before using it as a typed object.
- Planner providers (`PlannerPort`) only draft plans. Their output is
  untrusted and goes through `validatePlanDraft`; the planner service alone
  decides `status`/`clarification`, so no provider can mark a plan `ready`
  while information is missing. Plans cite ticket requirement IDs for steps,
  acceptance criteria and dependencies, never invented requirements.
- Label plan provenance honestly: `generatedBy.method` is `rule_based` for
  deterministic logic and `model` only for an actual AI model. Rule-based
  rationales must say they come from rules.
- Planning has no side effects: it does not execute steps, write files or
  change projects. Providers that call external services (such as a future
  Claude provider) live in `src/adapters`, are injected by `cli`, and are
  replaced by fakes in tests.
- External processes run only through `ProcessRunnerPort` (argument arrays,
  `shell: false`, always a timeout and an output cap). Never build a shell
  command string, and never put ticket or model text in arguments; send it
  on stdin. Tests use `FakeProcessRunner` or an injected fake `spawn`.
- The Claude Code provider runs `claude -p` with no tools (`--tools ""`),
  no MCP servers (`--strict-mcp-config`), and a permission mode that denies
  rather than prompts. Never add `--dangerously-skip-permissions`,
  `--allowedTools`, `--add-dir` or `--mcp-config` to planning. It uses the
  user's own Claude Code login; the factory never reads or requires an API
  key.
- Anything shown from an external process (stderr excerpts, diagnostics)
  goes through `safety/redact.ts` first. Never log prompts, ticket contents
  or environment values.
- No `any`. Prefer `readonly` data and `as const` tables.
- Every new module gets unit tests in `tests/`. Tests must not touch the
  network or real user directories; use fakes and virtual paths. This is
  enforced by `tests/setup/no-io.ts`, which fails any test calling `node:fs`,
  `node:child_process`, `node:net`, `node:http(s)` or `fetch`.
- The supported Node.js range lives in two places that must match:
  `engines.node` in package.json and `SUPPORTED_NODE_RANGES` in
  `src/factory/health.ts`. A unit test enforces this.
- Avoid new dependencies. Adding one needs a clear justification that the
  standard library cannot cover.

## Safety rules (non-negotiable)

1. **No credentials in source.** Never write tokens, keys or passwords into
   code, tests, fixtures, tickets, logs or commit messages. Secrets come only
   from the environment at the point of use and are never persisted or printed.
   `.env*` files are git-ignored; only `.env.example` (no real values) is tracked.
2. **No external API calls** from this foundation. Any future network adapter
   must be explicit, injectable, disabled in tests, and documented. The
   only one today is the Claude Code planner. It is opt-in
   (`--provider claude` or `FACTORY_PLANNER_PROVIDER=claude`) and talks to
   Claude only through the user's local `claude` CLI; it is never used by
   default or in tests.
3. **Workspace isolation.** The factory writes only inside `workspace/`,
   `runs/` and `tickets/`. Never write to `src/` or the project root at
   runtime. Resolve paths from ticket/model input with
   `safety/paths.resolveWithin` before use. Stored files never overwrite
   existing ones (exclusive create); IDs used as file names must match a
   strict pattern (see `TICKET_ID_PATTERN`). Config validation rejects runtime
   directories that overlap `src/` or contain the project root.
4. **No destructive operations** (force pushes, `rm -rf` outside `workspace/`,
   history rewrites) without explicit human approval.
5. **Honest reporting.** Report the actual results of builds and tests,
   including failures.

## Configuration

Environment variables (all optional): `FACTORY_WORKSPACE_DIR`,
`FACTORY_TICKETS_DIR`, `FACTORY_RUNS_DIR`, `FACTORY_LOG_LEVEL`, and for
planning `FACTORY_PLANNER_PROVIDER`, `FACTORY_CLAUDE_EXECUTABLE`,
`FACTORY_CLAUDE_TIMEOUT_MS`, `FACTORY_CLAUDE_MODEL`,
`FACTORY_CLAUDE_MAX_BUDGET_USD` (validated by `loadPlannerConfig`). See
`.env.example` and `src/factory/config.ts`.
