# Agentic Software Factory

An AI-powered, ticket-driven software delivery platform that transforms plain-text requirements into implementation plans, working code, independently validated results, and auditable reports.

A ticket enters as plain text. The factory checks it for safety, converts it into a structured implementation plan, and uses Claude Code to implement that plan inside an isolated workspace. The factory then independently validates the changes, runs approved tests, and generates a report explaining what was produced, how it was checked, and what remains open.

- **Results of the demo tickets** (three platform areas, run one after
  another in this repository): [demo/README.md](demo/README.md)
- **Quick start:** [below](#quick-start)
- **Full reference:** [Requirements](#requirements) onwards, and the
  per-stage pages in [docs/](docs/) (see [Reference](#reference))

## Quick start

You need Node.js (see [Requirements](#requirements)) and the
[Claude Code](https://docs.claude.com/en/docs/claude-code) CLI. Sign in to
Claude Code once with your own account by running `claude` interactively.
The factory uses that login. It needs no API key, and nothing else is
personal to the author.

```bash
npm install
npm run health                      # builds, then checks the environment

# 1. Give it a ticket: any plain-text file, as it comes from a ticket system.
node dist/cli/index.js ticket add my-ticket.txt     # prints the ticket ID, e.g. T-20261205-0123456789ab

# 2. Optional previews (they write nothing)
node dist/cli/index.js safety <ticket-id>
node dist/cli/index.js plan <ticket-id>

# 3. Implement it in the workspace (calls Claude Code)
node dist/cli/index.js execute <ticket-id> --provider claude

# 4. Validate it independently, running the tests
node dist/cli/index.js validate <ticket-id> --run-tests

# 5. Report: what was produced, how it was checked, what is open, time and cost
node dist/cli/index.js report <ticket-id>
```

- The workspace is `workspace/` (set `FACTORY_WORKSPACE_DIR` to change it).
  Tickets run one after another in the same workspace, so later tickets
  build on earlier ones.
- Every step saves its record to `runs/`, and reports are written as
  Markdown and JSON.
- Exit codes are listed under [Configuration](#configuration) and in each
  command's section.

## How it works

```
 ticket.txt
     │  ticket add          parse into requirements and acceptance criteria (copied, never invented)
     ▼
 tickets/<id>.json
     │  execute             ┌─ Safety Engine: ticket and plan → allowed / requires_review / blocked
     │                      ├─ planner (rule-based by default; Claude optional) → validated plan
     │                      ├─ workspace checks (isolation, symlinks, credentials, fingerprints)
     │                      └─ Claude Code in workspace/ with file tools only → structured report
     ▼                         the factory reconciles that report with the changes it observes itself
 runs/E-….json + .record.json
     │  validate --run-tests  integrity, syntax, screened tests under Node's permission model;
     │                        criteria pass only through declared, executed tests from this execution
     ▼
 runs/V-….json
     │  report              status rules R1–R11, open issues, duration, cost (read-only)
     ▼
 runs/RPT-….md / .json
```

**External systems** (product information system, CRM, ERP, login provider,
payment and similar) do not exist in this test. Claude Code builds a small,
clearly named local stand-in for each one it needs, and reports it. The
ticket report then lists every stand-in under "Outstanding issues". Nothing
is ever sent to a real system or address.

## Why this stack

- **TypeScript (strict) on Node.js.** The factory handles untrusted data:
  ticket text, model output and generated code. Strict types plus explicit
  schema validation catch malformed records before they are used.
  - Node.js is also what runs the generated tests. Its permission model
    (`--permission`, read-only access to the workspace, no addons) is the
    sandbox for them.
  - The whole factory needs nothing but Node.js and npm.
- **Claude Code CLI as the engine,** called as `claude -p` with a JSON
  schema for its output.
  - Reviewers use their own login. There is no API key handling and no
    paid service beyond Claude Code itself.
  - Claude Code's own permission system limits it to the workspace and to
    file tools.
- **Vitest** for the factory's own unit tests: about 1,500 tests, all without real
  file, network or process access (enforced by `tests/setup/no-io.ts`).
- **No other runtime dependencies.** Everything else uses the Node.js
  standard library.

## Key decisions

1. **The factory never trusts the model's word.**
   - Claude's report is reconciled with the file changes the factory
     observes itself.
   - "completed" is not "validated".
   - Validation ignores Claude's claims completely
     (`providerClaimsUsed: false`).
2. **Evidence must be explicit.**
   - An acceptance criterion passes only when a test that this execution
     created or modified ran and passed, and that test's name declares the
     criterion for this ticket (`[evidence <ticket-id> AC1]`).
   - File existence, syntax checks and criterion IDs alone never count.
3. **Safety is deny-by-default, in one place** (`src/safety`).
   - The ticket and plan are checked before anything runs.
   - Claude Code gets file tools only, inside the workspace.
   - Protected files are fingerprinted before and after each run.
   - Generated tests are screened before they run, and run with no
     network, process or other dangerous APIs.
4. **Requirements are copied, never invented.**
   - The parser keeps the ticket's own wording and acceptance-criteria IDs.
   - The planner must cite them.
   - Unclear tickets come back as `needs_clarification` instead of being
     guessed at.
5. **The rule-based planner is the default.**
   - It is deterministic, free and testable.
   - Claude planning is optional (`--planner claude`), and its output goes
     through the same validation.
6. **Every stage leaves an auditable record** in `runs/`: the execution,
   the plan and workspace manifest, the validation and the report. Each
   record has a strict ID, is written exclusively (never overwritten), and
   is redacted for secrets.

## Known limitations

- Only **JavaScript** test files run. TypeScript tests would need a
  compiler the validator does not execute, so they count as not tested.
- The factory **never installs packages** or runs `package.json` scripts.
  A ticket that needs a package is flagged for review, and its tests may
  be not verifiable.
- Node's permission model does **not block network access** on Node 22/24.
  The static test screen refuses network APIs, but it is a heuristic, not
  a full sandbox.
- The safety check of ticket text is **keyword-based**. It can block
  harmless wording, such as "do not modify the factory", and it is backed
  by the technical restrictions, not a replacement for them.
- The executor cannot run commands, so it cannot run its own tests.
  Mistakes in generated tests surface at validation, honestly, as failed or
  not-run checks.
- `workspace/` sits **inside the factory's repository**, whose own
  `package.json` declares `"type": "module"`. A generated JavaScript
  project without its own `package.json` would inherit that setting when
  run by hand.
  - The executor is therefore told to create a minimal `package.json` that
    states the module type (no dependencies, `"test": "node --test"`).
  - Validation is unaffected either way: its permission flags stop Node
    reading files outside the workspace.
- A passed criterion means a test declaring it passed. Whether that test
  really checks the criterion still deserves a human review, and the
  report says so.

## Requirements

- Node.js **22.12+ (22.x)**, **24.x** or **26+** — exactly `^22.12.0 || ^24.0.0 || >=26.0.0`,
  the range Vitest 5 supports. Odd-numbered releases (23.x, 25.x) are not supported, and the
  health check fails on them.
- npm (bundled with Node.js)
- Git

## Installation

```bash
git clone <repository-url> agentic-software-factory
cd agentic-software-factory
npm install
```

No credentials or network services are needed.

## Running

Build and run the health check:

```bash
npm run health
```

Expected output on a ready machine:

```
Software Factory health check
  [PASS] node-version: Node.js 24.x (supported: ^22.12.0 || ^24.0.0 || >=26.0.0)
  [PASS] configuration: Configuration valid (log level: info)
  [PASS] directory:source: .../src exists
  [PASS] directory:workspace: .../workspace exists and is writable
  [PASS] directory:tickets: .../tickets exists and is writable
  [PASS] directory:runs: .../runs exists and is writable
  [PASS] workspace-isolation: Workspace is separate from factory source

Factory environment is ready.
```

The command exits with `0` when healthy, `1` when any check fails and `2` on
usage errors. For machine-readable output:

```bash
npm run build
node dist/cli/index.js health --json
```

Other CLI commands:

```bash
node dist/cli/index.js help
node dist/cli/index.js ticket add <file>   # see docs/tickets.md
node dist/cli/index.js plan <ticket-id>    # see "Requirement planner" and "Planning with Claude Code"
node dist/cli/index.js execute <ticket-id> --provider claude   # see "Executing plans with Claude Code"
node dist/cli/index.js validate <ticket-id> [--run-tests]       # see "Independent validation"
node dist/cli/index.js safety <ticket-id>                       # see "Safety Engine"
node dist/cli/index.js report <ticket-id> [--format json]       # see "Reporting"
```

## Development

| Command             | What it does                                  |
| ------------------- | --------------------------------------------- |
| `npm run typecheck` | Strict type check of `src/` and `tests/`      |
| `npm run build`     | Compile `src/` to `dist/`                     |
| `npm test`          | Run the unit tests once (Vitest)              |
| `npm run test:watch`| Run tests in watch mode                       |
| `npm run check`     | typecheck, build and test in one go           |

Unit tests never touch the real filesystem, network or child processes:
`tests/setup/no-io.ts` replaces those Node modules (and `fetch`) with guards
that fail any test calling them. Use the in-memory fakes for the adapter ports
instead.

## Reference

The detailed reference for each stage lives in [docs/](docs/):

| Page | Covers |
| ---- | ------ |
| [Tickets](docs/tickets.md) | Input format, how tickets are parsed and stored, examples |
| [Planning](docs/planning.md) | The requirement planner, the rule-based provider, planning with Claude Code |
| [Execution](docs/execution.md) | Executing plans with Claude Code: workspace isolation, permissions, failures |
| [Validation](docs/validation.md) | Independent validation: what is checked, the test execution policy, acceptance-criteria evidence |
| [Safety](docs/safety.md) | The Safety Engine: policies, ticket assessment, workspace and sensitive-file protection |
| [Reporting](docs/reporting.md) | Ticket reports: lifecycle, overall status rules (R1-R11), output, duration and cost |

## Configuration

All settings are optional environment variables (see `.env.example`):

| Variable                | Default       | Notes                                   |
| ----------------------- | ------------- | --------------------------------------- |
| `FACTORY_WORKSPACE_DIR` | `./workspace` | Must not overlap `src/` or contain root |
| `FACTORY_TICKETS_DIR`   | `./tickets`   | Same rule                               |
| `FACTORY_RUNS_DIR`      | `./runs`      | Same rule                               |
| `FACTORY_LOG_LEVEL`     | `info`        | `debug`, `info`, `warn` or `error`      |
| `FACTORY_PLANNER_PROVIDER` | `rule-based` | `rule-based` or `claude`; `plan --provider` overrides it |
| `FACTORY_CLAUDE_EXECUTABLE` | `claude` | A name on `PATH`, or a path (relative paths are resolved from the project root) |
| `FACTORY_CLAUDE_TIMEOUT_MS` | `300000` | 1000 to 3600000 |
| `FACTORY_CLAUDE_MODEL` | Claude Code's default | Model alias or name, e.g. `opus` or `sonnet` |
| `FACTORY_CLAUDE_MAX_BUDGET_USD` | no cap | Spending cap per planning call |
| `FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS` | `1800000` | 1000 to 14400000; per `execute` call |
| `FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD` | no cap | Spending cap per execution call (recommended) |
| `FACTORY_VALIDATION_TEST_TIMEOUT_MS` | `120000` | 1000 to 1800000; per test file run by `validate --run-tests` |

Relative paths are resolved against the project root. Invalid values make the
health check fail with a clear message. The planner settings are checked when
`plan` runs, and the planner and execution settings when `execute` runs.
`execute` uses the same executable and model as planning. The validation setting is checked when `validate` runs.
The health check does not need Claude Code.

## Project layout

```
src/cli        CLI entry point and command dispatch
src/factory    Core logic: configuration, health checks
src/factory/tickets  Ticket input, parser, IDs, validation, repository, ingestion
src/factory/planner  Requirement planner: service, provider port, validation, rule-based provider
src/factory/execution  Execution engine: service, provider port, workspace checks, reconciliation, execution record
src/factory/validation  Independent validation: service, ports, file/syntax checks, test policy, acceptance mapping
src/factory/runs  Runs repository: execution results, execution records, validation reports, ticket reports;
                  default execution selection (select.ts)
src/factory/reporting  Reporting engine: report assembly, status precedence, report validation, Markdown
src/adapters   Filesystem, clock, random, runtime and process ports, with Node implementations
src/adapters/claude-code  Claude Code planner and executor (prompts, schemas, response parsing)
src/adapters/validation  Workspace reader, syntax checkers and restricted test runner for validation
src/safety     Safety Engine: central policy, ticket assessment, operation decisions,
               Claude Code permission policy, sensitive files, secrets, redaction, paths
src/types      Shared types
tests          Vitest unit tests (tests/support: in-memory fakes, incl. a virtual file tree)
workspace      Isolated area for target projects (contents git-ignored)
tickets        Stored tickets (<id>.json, git-ignored)
runs           Execution results (<E-id>.json), execution records (<E-id>.record.json),
               validation reports (<V-id>.json) and ticket reports (<RPT-id>.json and
               <RPT-id>.md) (contents git-ignored)
docs           Per-stage reference pages (tickets, planning, execution, validation,
               safety, reporting)
demo           Demo tickets as ingested, their ticket reports and a snapshot of the
               workspace they built (static; the factory never reads it)
```

See [CLAUDE.md](CLAUDE.md) for architecture details, coding conventions and
safety rules.
