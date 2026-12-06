# CLAUDE.md — Agentic Software Factory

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
              input.ts (accept raw text), parser.ts (text -> structure:
              the single pass over the lines), text-structure.ts (list
              items, markdown headings, sentences, requirement language),
              title.ts (extractTitle), headings.ts (plain and numbered
              section headings), clarification.ts (clarification reasons),
              acceptance.ts (acceptance criteria headings, "AC1:" labels,
              ID settling),
              id.ts (ID generation), validation.ts (schema checks),
              repository.ts (storage via FileStoragePort), ingest.ts
              (orchestrates the others). index.ts re-exports them.
    planner/  Requirement planner: port.ts (PlannerPort, the provider
              interface), service.ts (planTicket orchestration and
              readiness), input-validation.ts, plan-validation.ts
              (validateImplementationPlan, readiness codes),
              draft-validation.ts (validatePlanDraft, draft fields and the
              ticket's own criteria), plan-schema.ts (limits, type guards,
              shared field checks), errors.ts, rule-based-provider.ts (deterministic provider).
    execution/  Execution engine, provider-independent: port.ts
              (ExecutionPort), service.ts (executePlan: decides status),
              input-validation.ts, workspace.ts (prepareWorkspace isolation
              checks, observeWorkspace), reconcile.ts (report vs observed
              changes), validation.ts (report/result schemas), id.ts
              (E-<date>-<hex> IDs), errors.ts, record.ts (execution record:
              plan + post-run workspace manifest, saved next to the result).
    validation/ Independent validation, provider-independent: port.ts
              (WorkspaceReaderPort, SyntaxCheckerPort, TestRunnerPort),
              service.ts (validateExecution: orchestrates the steps, decides
              status), context.ts (ValidationDeps, ValidateOptions,
              VALIDATION_LIMITS, shared helpers), workspace-checks.ts
              (since-execution and unexpected-file checks), inspect-files.ts
              (file and syntax checks), run-tests.ts (package scripts,
              discovery, evidence scope, running tests), input-validation.ts,
              files.ts (language, decoding, malformed output), syntax.ts
              (JSON, HTML structure), test-policy.ts (discovery, static
              screening, package.json script inspection, TAP parsing),
              acceptance.ts (test evidence -> acceptance criteria, only
              from test files the execution created or modified;
              currentExecutionTestFiles, regressionIdWarnings,
              evidenceDeclarationWarnings), evidence-declaration.ts
              ("[evidence <ticket-id> AC1]" parsing and checks), result.ts
              (status decision, result schema and honesty rules), id.ts
              (V-<date>-<hex> IDs), errors.ts.
    runs/     repository.ts: RunsRepository for runs/ (execution results,
              execution records, validation reports, ticket reports as
              <RPT-id>.json and .md; exclusive writes). select.ts:
              selectDefaultExecution (newest execution that changed files),
              shared by validate and report.
    reporting/  Reporting engine, read-only and independent of Claude:
              service.ts (generateTicketReport loads ticket, execution,
              record/plan, validation), assemble.ts (assembleReport combines
              them, takes the recorded safety decision or asks the
              SafetyEngine, redacts with safety/redact.ts), contracts.ts
              (ReportSources, ReportDeps, ReportError), sections.ts (one
              report section per record, durationMs, redactDeep), issues.ts
              (outstanding issues, limitations), status.ts (OVERALL_STATUS_RULES R1-R11,
              decideOverallStatus), validation.ts (validateTicketReport
              honesty rules), markdown.ts (renderReportMarkdown, escaping),
              id.ts (RPT-<date>-<hex> IDs).
  adapters/   Ports (interfaces) plus Node.js implementations:
              filesystem.ts (FileSystemPort for checks, FileStoragePort for
              reading/writing files), clock.ts, random.ts, runtime.ts,
              process.ts (ProcessRunnerPort: spawn without a shell, timeout,
              AbortSignal, output cap, SIGTERM then SIGKILL), workspace.ts
              (WorkspaceInspectorPort: realpath and lstat-based snapshots
              that never follow symlinks). fs-errors.ts holds Node-free
              helpers that core code may import.
    claude-code/  PlannerPort and ExecutionPort backed by the local
              Claude Code CLI. Planning:
              prompt.ts (system prompt, stdin prompt, PlanDraft JSON
              schema), response.ts (envelope parsing, failure
              classification), provider.ts (createClaudeCodePlanner,
              CLI arguments). Execution: execution-prompt.ts (rules, stdin
              prompt, ExecutionReport schema), execution-response.ts
              (report and permission denials), executor.ts
              (createClaudeCodeExecutor, buildExecutorArgs). They implement
              ports defined in factory/, so they import those ports' types
              (type-only).
    validation/  Node implementations of the validation ports:
              workspace-reader.ts (O_NOFOLLOW reads, lstat per component),
              syntax-validator.ts (node --check; installed TypeScript via
              transpileModule or tsc), test-runner.ts (node --test-reporter=tap
              under the permission model), node-permissions.ts (flags, empty
              env, isolation notes), validation-provider.ts.
  safety/     The Safety Engine, the single home of the safety policy. Pure
              (no I/O) and independent of Claude Code:
              policy.ts (SAFETY_POLICIES table and shared constants:
              protected factory/workspace paths, review paths, Claude Code
              tools, forbidden flags and executables), engine.ts
              (SafetyEngine: assessTicket, evaluate; createSafetyEngine,
              defaultSafetyEngine), ticket-assessment.ts (keyword rules over
              ticket and plan text -> allowed/requires_review/blocked),
              operations.ts (evaluateOperation, deny by default), claude.ts
              (checkClaudeArgs allowlist), sensitive-files.ts
              (isSensitivePath: names and locations), secrets.ts
              (findSecretsInText: content, never values), redact.ts, paths.ts
              (resolveWithin, relativePathProblem). Every write that comes
              from ticket or model input goes through here.
  types/      Shared type definitions only. No runtime code.
tests/        Vitest unit tests (`*.test.ts`), mirroring src modules.
  support/    Shared fakes: MemoryFileStorage (with failure injection via
              failOn), fixedClock, sequenceRandom, makeTicket,
              fakeProvider/makeDraft for planner tests, and
              FakeProcessRunner/claudeResult for process and Claude tests.
              workspace.ts: MemoryTree (virtual file tree with symlinks for
              the real inspector), factoryTree, noExecutionDeps.
              execution.ts: makePlan, makeReport, fakeExecutor,
              succeedingExecutor, executionDeps, setup.
              validation.ts: makeExecutionResult, GOOD_FILES,
              setupValidation, fakeSyntax, fakeTests, tap, validationDeps.
              workspace.ts also has MemoryTree.readerFs() and
              noValidationDeps.
              reporting.ts: reportFixture (ticket, execution and record in
              MemoryFileStorage), validateFixture (real validation service,
              stored result), reportDeps.
  setup/      no-io.ts guard (see conventions).
workspace/    Runtime: target project checkouts. Git-ignored contents.
tickets/      Stored tickets, one <id>.json per ticket. The JSON files are
              git-ignored (`tickets/T-*.json`); other files here stay tracked.
runs/         Runtime: run logs and artifacts. Git-ignored contents.
demo/         Static record of the demo runs: ticket texts, reports and a
              workspace snapshot. Never read or written by the factory.
docs/         Per-stage reference (tickets, planning, execution, validation,
              safety, reporting), linked from README.md. Protected like
              README.md: a run that changes it fails.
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
| `node dist/cli/index.js execute <id> --provider claude` | Plan and execute a ticket in the workspace (uses Claude Code) |
| `node dist/cli/index.js safety <id>` | Assess a ticket against the safety policy (`--policies` lists them) |
| `npx vitest run tests/safety tests/cli-safety.test.ts` | Run the Safety Engine tests only |
| `node dist/cli/index.js validate <id> [--run-tests]` | Independently validate the ticket's latest execution that changed files |
| `node dist/cli/index.js report <id> [--execution <id>] [--format markdown\|json]` | Combine stored records into a ticket report (saved to `runs/`) |
| `npx vitest run tests/reporting tests/cli-report.test.ts` | Run the reporting tests only |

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
- Acceptance criteria stated in a ticket (items in an explicitly recognised
  "Acceptance criteria" section; an "ACn:" item elsewhere stays a
  requirement) live in `Ticket.acceptanceCriteria`, never in
  `requirements`, with the ticket's own IDs (`idSource`). Absent means the
  ticket states none (older tickets keep working); only then may a planner
  derive criteria from requirements. When present, plans must carry exactly
  those criteria (same IDs and text, none added, merged or dropped);
  `validatePlanDraft` enforces this.
- Validate untrusted data (anything read from disk or supplied by a user)
  with the validation module before using it as a typed object.
- Planner providers (`PlannerPort`) only draft plans. Their output is
  untrusted and goes through `validatePlanDraft`; the planner service alone
  decides `status`/`clarification`, so no provider can mark a plan `ready`
  while information is missing. Plans cite ticket requirement IDs for steps
  and dependencies (at least one each), never invented requirements.
  Acceptance criteria derived from requirements cite at least one; criteria
  the ticket states itself cite the requirements they check, or none when no
  requirement reliably matches.
- The Claude planner's `--json-schema` is a command-line argument, so it
  holds no ticket text: only generated IDs (`R1`, `AC1`), platform area IDs
  and fixed values. Ticket text (description, requirements, criteria) goes
  on stdin.
- Label plan provenance honestly: `generatedBy.method` is `rule_based` for
  deterministic logic and `model` only for an actual AI model. Rule-based
  rationales must say they come from rules.
- Planning has no side effects: it does not execute steps, write files or
  change projects. Providers that call external services (such as the
  Claude Code provider) live in `src/adapters`, are injected by `cli`, and
  are replaced by fakes in tests.
- Execution providers (`ExecutionPort`) only implement a plan and report
  on it. Their report is untrusted: it goes through
  `validateExecutionReport`, and the execution service alone decides the
  status by reconciling it with workspace changes it observes itself.
  Never report `completed` from an exit code or a provider's claim alone.
  Only a `ready` plan is executed; otherwise the result is
  `needs_clarification`. Every result says
  `independentValidation: "not_performed"`: execution is not validation.
- Safety rules live in `src/safety` (the Safety Engine). Do not add a
  second copy of a rule elsewhere: import the constant or call the engine.
  New safety rules get a policy ID in `SAFETY_POLICY_IDS` and an entry in
  `SAFETY_POLICIES`. Unknown operations are blocked; keep it deny-by-default.
- `executePlan` assesses the ticket and plan with the injected
  `SafetyEngine` (default: `defaultSafetyEngine`) before `prepareWorkspace`.
  `blocked` never executes (`safety_blocked`); `requires_review` executes
  only with `acceptReview` (`--accept-review`), otherwise
  `safety_review_required`. Never convert an unsafe ticket into execution,
  and never let `acceptReview` override `blocked`. The assessment is
  recorded in `ExecutionResult.safety`.
- Both Claude Code adapters call `refuseUnsafeArgs` (`checkClaudeArgs`)
  right before starting the CLI. Changing their arguments means changing
  the policy in `src/safety/claude.ts` too, deliberately; never loosen it to
  make a flag pass.
- Findings and errors name files, kinds and lines, never secret values.
  Test fixtures assemble fake secrets at runtime; never commit a
  secret-shaped literal.
- Execution runs only in the configured `workspaceDir` (no second workspace
  setting), after `prepareWorkspace` has checked it: canonical realpath, not
  the factory or inside `src/`, `tests/`, `.git/`, ...; no overlap with
  tickets/runs; no symlinks escaping it; no credential files in it (by
  name, location and, with a reader, content). The protected factory files
  are fingerprinted before and after each run, and any change fails it
  (`factory_modified`); so are the workspace's `.git/config`, `.git/hooks`,
  `.git/info`, `.git/HEAD` and `.claude/` (`workspace_metadata_modified`). Walks use `lstat` and never
  follow symlinks.
- Validation (`factory validate`) never trusts the execution report:
  Claude's claims are not evidence (`evidence.providerClaimsUsed` is always
  `false`). The validation service alone decides the status from its own
  checks. An acceptance criterion is `passed` only with evidence from executed
  test cases that declare it explicitly for the selected ticket
  (`[evidence <ticket-id> AC1]` in the test name, parsed by
  `evidence-declaration.ts`; every listed ID must be one of the plan's
  criteria). A criterion ID alone in a test name is never evidence, and
  missing, malformed, ambiguous or other-ticket declarations count for
  nothing. Never interpret assertions to infer coverage; file existence,
  syntax or Claude's statements never pass a criterion. `passed` needs every criterion passed and no failed
  check. Each check states its basis: `tested`, `static`, `not_tested` or
  `not_supported`. Criterion evidence comes only from test files the
  selected execution created or modified (`scope: "current_execution"`,
  from the factory-observed `ExecutionResult.files`, corroborated by the
  record's manifest). Every other test file is a `regression` check: it
  still runs under the same policy and its failure still fails validation,
  but it is never evidence, because criterion IDs (`AC1`, ...) repeat
  across tickets in a shared workspace. Missing or malformed file metadata
  must never promote a regression test to evidence, and a test result
  without a scope is never evidence. Validation must not modify the workspace; it re-observes
  the workspace afterwards and fails if anything changed.
- Reporting (`factory report`) only reads records: no workspace access, no
  processes, no Claude. It reuses the repositories (schema-validated reads),
  `selectDefaultExecution`, the Safety Engine and `redactSecrets`; do not
  copy their logic into `factory/reporting`. The overall status comes only
  from `decideOverallStatus`, whose precedence (R1-R11) is documented in
  docs/reporting.md ("Overall status"); change the table, that page and the
  tests together.
  Missing or corrupt records are `unavailable`/`not_validated`/`not_recorded`
  and never count as success; only R10 yields `completed`, and
  `validateTicketReport` rejects a `completed` report unless safety is not
  blocked, execution completed, validation passed and every criterion passed
  with evidence. Provider claims are shown as claims
  (`providerClaimsUsedAsEvidence: false`). Cost and tokens are only the
  provider-reported `ExecutionResult.usage` (sanitised by `sanitizeUsage`);
  never estimate them.
- Generated code is untrusted. Tests run only with `--run-tests`, only for
  JavaScript test files that pass the static screen in `test-policy.ts`
  (relative imports and allowed built-ins only, no packages, no network or
  process APIs, no eval), via the factory's own `node` with
  `--permission --allow-fs-read=<workspace> --no-addons`, an empty
  environment, a timeout and an output cap. Never run package.json scripts
  (`npm test`, lifecycle scripts) or install packages; only inspect them.
  Never claim the runner is a full sandbox: Node's permission model does not
  block network access on Node 22/24. The executor's system prompt
  (`execution-prompt.ts`) describes the screen so generated tests are not
  refused; a test in `tests/adapters/claude-code-executor.test.ts` checks its
  examples against `ALLOWED_BUILTINS` and `hazardsIn`. When the screen
  changes, update the prompt with it; the prompt never replaces the screen.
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
- The Claude Code executor runs `claude -p` with the workspace as `cwd` and
  exactly the file tools `Read,Write,Edit,Glob,Grep`, plus `--restricted`,
  `--permission-mode acceptEdits`, `--permission-prompts none`,
  `--strict-mcp-config` and `--disable-slash-commands`. Never give it Bash or
  any shell, web or agent tools, MCP servers, `--add-dir`,
  `--dangerously-skip-permissions`, `--allowedTools` or
  `bypassPermissions`. If a plan needs more, Claude must report the step as
  blocked; do not widen permissions.
- In a workspace without a package.json, the executor creates a minimal one
  that states the module type (no dependencies, `"test": "node --test"`).
  The workspace sits inside this repository, whose package.json declares
  `"type": "module"`, so generated code must not inherit it. A unit test
  checks that the suggested manifest passes `inspectPackageScripts`.
- External systems (PIM, CRM, ERP, login, payment, email) never exist. The
  executor builds a labelled local stand-in with fictional data and reports
  it in `ExecutionReport.standIns`. The factory carries the list into
  `ExecutionResult.standIns`, and the ticket report lists each stand-in as an
  outstanding issue. The list is a provider claim: it never changes a status
  and is never evidence. Other missing dependencies stay blockers.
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
   only ones today are the Claude Code planner and executor. They are
   opt-in (`plan --provider claude` or `FACTORY_PLANNER_PROVIDER=claude`;
   `execute --provider claude`, which is required), talk to Claude only
   through the user's local `claude` CLI, and are never used by default or
   in tests.
3. **Workspace isolation.** The factory writes only inside `workspace/`,
   `runs/` and `tickets/`. Never write to `src/` or the project root at
   runtime. Resolve paths from ticket/model input with
   `safety/paths.resolveWithin` before use. Stored files never overwrite
   existing ones (exclusive create); IDs used as file names must match a
   strict pattern (see `TICKET_ID_PATTERN`, `EXECUTION_ID_PATTERN`,
   `VALIDATION_ID_PATTERN`, `REPORT_ID_PATTERN`). Config
   validation rejects runtime directories that overlap `src/` or contain the
   project root. Claude Code may change files only in the workspace; the
   execution service verifies that afterwards.
4. **No destructive operations** (force pushes, `rm -rf` outside `workspace/`,
   history rewrites) without explicit human approval.
5. **Honest reporting.** Report the actual results of builds and tests,
   including failures.

## Configuration

Environment variables (all optional): `FACTORY_WORKSPACE_DIR`,
`FACTORY_TICKETS_DIR`, `FACTORY_RUNS_DIR`, `FACTORY_LOG_LEVEL`, and for
planning `FACTORY_PLANNER_PROVIDER`, `FACTORY_CLAUDE_EXECUTABLE`,
`FACTORY_CLAUDE_TIMEOUT_MS`, `FACTORY_CLAUDE_MODEL`,
`FACTORY_CLAUDE_MAX_BUDGET_USD` (validated by `loadPlannerConfig`), and for
execution `FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS` and
`FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD` (validated by
`loadExecutionConfig`, which shares the executable and model settings), and
for validation `FACTORY_VALIDATION_TEST_TIMEOUT_MS` (validated by
`loadValidationConfig`). See
`.env.example` and `src/factory/config.ts`.

CLI: `factory execute <ticket-id> --provider claude [--planner ...] [--json]`
exits 0 completed, 1 failed/error, 2 usage, 3 needs_clarification,
4 blocked, 5 partially_completed, 130 cancelled, and saves the result to
`runs/<execution-id>.json` plus `runs/<execution-id>.record.json` (the
executed plan and a post-run workspace manifest, needed by validation).

CLI: `factory execute ... --accept-review` runs a ticket whose safety
assessment is `requires_review` (never `blocked`); `blocked` and unaccepted
reviews exit 4 with `safety_blocked` / `safety_review_required`.

CLI: `factory safety <ticket-id> [--json]` exits 0 allowed, 3
requires_review, 4 blocked, 1 error, 2 usage; `factory safety --policies`
lists the policies.

CLI: `factory validate <ticket-id> [--execution <id>] [--run-tests] [--json]`
exits 0 passed, 1 failed/invalid input, 2 usage, 3 not_verifiable,
4 blocked (no execution or record), 5 partially_passed, 130 cancelled, and
saves the report to `runs/<validation-id>.json`.

CLI: `factory report <ticket-id> [--execution <id>] [--format markdown|json]
[--json]` exits 0 completed, 1 failed/error, 2 usage, 3 needs_clarification,
4 blocked, 5 partially_completed, 6 not_verifiable, prints the chosen format
and always saves `runs/<report-id>.json` and `runs/<report-id>.md`.
