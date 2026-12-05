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
  factory/    Core domain logic (config loading/validation, health checks,
              and later the ticket pipeline). Pure where possible; no direct
              I/O. It talks to the outside world only through adapter ports.
  adapters/   Ports (interfaces) plus Node.js implementations for the
              filesystem, runtime, and later git, process execution and model
              providers. Tests substitute fakes for these.
  safety/     Guardrails: path containment, workspace isolation, and later
              command allowlists and secret redaction. Every write that
              comes from ticket or model input goes through here.
  types/      Shared type definitions only. No runtime code.
tests/        Vitest unit tests (`*.test.ts`), mirroring src modules.
workspace/    Runtime: target project checkouts. Git-ignored contents.
tickets/      Ticket definitions (input). Tracked.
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
- Return results (`{ ok: true, ... } | { ok: false, ... }`) for expected
  failures; throw only for programmer errors or safety violations.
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
   must be explicit, injectable, disabled in tests, and documented.
3. **Workspace isolation.** The factory writes only inside `workspace/`,
   `runs/` and `tickets/`. Never write to `src/` or the project root at
   runtime. Resolve paths from ticket/model input with
   `safety/paths.resolveWithin` before use. Config validation rejects runtime
   directories that overlap `src/` or contain the project root.
4. **No destructive operations** (force pushes, `rm -rf` outside `workspace/`,
   history rewrites) without explicit human approval.
5. **Honest reporting.** Report the actual results of builds and tests,
   including failures.

## Configuration

Environment variables (all optional): `FACTORY_WORKSPACE_DIR`,
`FACTORY_TICKETS_DIR`, `FACTORY_RUNS_DIR`, `FACTORY_LOG_LEVEL`. See
`.env.example` and `src/factory/config.ts`.
