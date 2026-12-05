# PULS Software Factory

An AI-powered, ticket-driven software engineering automation system, built for
the PULS Software Factory Capability Test. This repository currently contains
a strict TypeScript CLI with ticket ingestion, requirement planning (rule-based
or Claude Code) and plan execution with Claude Code in an isolated workspace,
plus configuration validation, a health check, safety guardrails and a test
suite.

## Requirements

- Node.js **22.12+ (22.x)**, **24.x** or **26+** — exactly `^22.12.0 || ^24.0.0 || >=26.0.0`,
  the range Vitest 5 supports. Odd-numbered releases (23.x, 25.x) are not supported, and the
  health check fails on them.
- npm (bundled with Node.js)
- Git

## Installation

```bash
git clone <repository-url> puls-software-factory
cd puls-software-factory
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
node dist/cli/index.js ticket add <file>   # see "Tickets" below
node dist/cli/index.js plan <ticket-id>    # see "Requirement planner" and "Planning with Claude Code"
node dist/cli/index.js execute <ticket-id> --provider claude   # see "Executing plans with Claude Code"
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

## Tickets

The factory turns plain-text tickets into structured, validated ticket
objects and stores them as JSON.

### Input format

Any plain text. There are no templates or required fields: write the ticket
the way you would in an issue tracker or an email. The parser recognises
common plain-text conventions when they are present:

| Convention | Examples |
| --- | --- |
| Title | the first line; or `# Heading`; or `Title:` / `Subject:` / `Summary:` |
| Section headings | `## Scope`, `Requirements:`, a short line on its own such as `Objective`, or numbered headings such as `1. Ticket Input` (see below) |
| Bullet items | `-`, `*`, `+`, `•`, and checkboxes `- [ ]` / `- [x]` |
| Numbered or lettered items | `1.` `1)` `(1)` `a.` `a)` `(a)` |
| Nested items | indented items, or bullets under a numbered item |
| Lead-in lines | a longer line ending in `:` followed by a list (`Create a model containing:`) |
| Requirement sentences | prose using `must`, `shall`, `should`, `need(s) to`, `has/have to`, `is/are required`, or starting with `Do not`, `Never`, `Always`, `Ensure`, `Make sure` |

Limits: the input must be non-empty text with no NUL bytes, at most
**100,000 characters**. LF, CRLF and CR line endings are all accepted.

### How tickets are parsed

1. **Input check** (`src/factory/tickets/input.ts`): rejects non-text, empty,
   whitespace-only, oversized and binary input. The size check runs first,
   and files are size-checked before being read.
2. **Parse** (`parser.ts`): finds the title, section headings, list items
   (with nesting) and requirement sentences. Each requirement records its line
   number in the original text, its parent item and its section.
   A numbered list is read as section headings (`1. Ticket Input`, then that
   section's content) only when it has at least two items and every item is
   short Title Case text, with no closing punctuation or requirement wording,
   and its own content below it. Otherwise numbered items stay requirements.
3. **No invented content.** Every requirement is copied from the ticket with
   only its list marker removed (wrapped lines are joined with a space).
   Prose without requirement language is left out, not reworded.
4. **Clarification.** If extraction is unreliable, the ticket gets status
   `needs_clarification` with machine-readable reasons:
   `missing_title`, `no_requirements`, `too_short` (fewer than 5 words),
   `unresolved_markers` (`TBD`, `TBC`, `TODO`, `FIXME`, `??`) and
   `open_questions` (a `?` ending a word, but not inside a URL), with line numbers where relevant.
   Otherwise the status is `new`.
5. **ID and timestamp** (`id.ts`): IDs look like `T-20261205-3f9a1c0b7e42`
   (UTC date plus 48 random bits). The generator never repeats an ID within
   a process, and the repository refuses existing IDs, so ingestion retries
   with a fresh ID on a clash.
6. **Validate** (`validation.ts`): checks required fields, status, ISO 8601
   timestamp, ID format, requirement structure and maximum length, and
   returns every problem with its field path.

The original text is always kept, unchanged, in `description`.
`classification` is optional metadata that the parser never fills in (there
are no built-in categories); later stages or people may add it.

### How tickets are stored

Each ticket is a JSON file at `<tickets dir>/<id>.json`, where the tickets
directory is `./tickets` or `FACTORY_TICKETS_DIR`. Saving never overwrites:
the file is created with an exclusive create, so an existing ID fails with a
`duplicate` error. Reading a missing ID gives `not_found`. Listing skips
(and reports) files that are corrupt or fail validation, and ignores
non-ticket files such as `.gitkeep`.

Stored ticket files (`tickets/T-*.json`) are runtime data and are git-ignored.
Other files in `tickets/`, such as example plain-text inputs, are not ignored.

### Example usage

```bash
npm run build
cat > /tmp/export.txt <<'TXT'
Add CSV export to reports

Users need to download report data.

Requirements:
- Export the currently filtered rows
- Use UTF-8 encoding
- The file name must include the report date
TXT

node dist/cli/index.js ticket add /tmp/export.txt
node dist/cli/index.js ticket list
node dist/cli/index.js ticket show T-20261205-3f9a1c0b7e42 --json
```

`ticket add` prints the stored ticket:

```
Saved T-20261205-3f9a1c0b7e42  [new]  Add CSV export to reports
Created: 2026-12-05T09:30:00.000Z
Requirements:
  R1 (line 3): Users need to download report data.
  R2 (line 6): Export the currently filtered rows
  R3 (line 7): Use UTF-8 encoding
  R4 (line 8): The file name must include the report date
```

Exit codes: `0` success, `1` rejected input, missing ticket or storage error,
`2` usage error. Add `--json` to any `ticket` command for machine-readable output.

From code:

```ts
import { systemClock } from './src/adapters/clock.js';
import { nodeFileSystem } from './src/adapters/filesystem.js';
import { cryptoRandom } from './src/adapters/random.js';
import {
  FileTicketRepository,
  createTicketIdGenerator,
  ingestTicket,
} from './src/factory/tickets/index.js';

const repository = new FileTicketRepository(nodeFileSystem, '/path/to/tickets');
const result = ingestTicket('Fix login\n\n- Users must be able to log in with email', {
  clock: systemClock,
  generateId: createTicketIdGenerator({ clock: systemClock, random: cryptoRandom }),
  repository,
});
if (result.ok) console.log(result.value.id, result.value.requirements);
else console.error(result.error);
```

## Requirement planner

The planner turns a validated ticket into an implementation plan. It only
plans: it never executes steps, writes files or calls external services.

### Architecture

`src/factory/planner/`, one responsibility per module:

| Module | Responsibility |
| --- | --- |
| `port.ts` | `PlannerPort`, the interface every planning provider implements |
| `service.ts` | `planTicket`: orchestrates validation, the provider call and readiness |
| `input-validation.ts` | Checks the input is a valid, plannable ticket (reuses the ticket validator) |
| `plan-validation.ts` | Validates provider drafts and complete plans; readiness rules |
| `errors.ts` | `PlannerError` codes and messages |
| `rule-based-provider.ts` | Deterministic provider (`method: "rule_based"`) |

The plan types live in `src/types/plan.ts` and reuse the ticket types
(a plan references its ticket by `Pick<Ticket, 'id' | 'title' | 'status' | 'createdAt'>`).

```
ticket (unknown) ─► input validation ─► provider.plan() ─► draft validation ─► readiness ─► plan validation ─► Result
                         │ invalid_input        │ provider_failed     │ invalid_plan                         │ invalid_plan
```

The provider only drafts. The service, not the provider, decides `status`
and `clarification`, and it validates the provider's output as untrusted
data, so a provider cannot mark an under-specified ticket as ready or slip
malformed data into a plan.

### Input and output

**Input:** a `Ticket` from the ingestion module (any value is accepted and
validated). Tickets with status `done` are rejected with `invalid_input`.

**Output:** `Result<ImplementationPlan, PlannerError>`. A plan contains:

| Field | Meaning |
| --- | --- |
| `ticket` | Reference to the original ticket: `id`, `title`, `status`, `createdAt` |
| `summary` | Short summary |
| `platformAreas` | `{ areas, primary? }`. Each area has an `area`, a `confidence` (`high`/`medium`/`low`), a `rationale` and the `requirementIds` that support it. Zero areas means unknown, several means cross-area. |
| `complexity` | `{ level, rationale }`, where level is `low`, `medium`, `high` or `unknown`. It is an estimate, never a measurement, and the rationale is required. |
| `steps` | `S1`, `S2`, ... each with `description`, the `requirementIds` it implements (at least one) and `dependsOn` (earlier steps only) |
| `acceptanceCriteria` | `AC1`, ... each derived from at least one ticket requirement |
| `dependencies` | `D1`, ... each citing the requirement that states it |
| `assumptions` | `A1`, ... stated explicitly |
| `risks` | `K1`, ... |
| `unresolvedQuestions` | `Q1`, ... with source `lines` in the ticket where applicable |
| `clarification` | `{ required, reasons }` |
| `status` | `ready` or `needs_clarification` |
| `createdAt` | ISO 8601 UTC timestamp, not earlier than the ticket's |
| `generatedBy` | `{ provider, method }`, where method is `rule_based` or `model` |

The 10 platform areas (`PLATFORM_AREAS`) are `website_pages`, `content`,
`product_data`, `search_ai_assistant`, `leads_crm`, `customer_login`,
`documents`, `prices_stock`, `webshop` and `operations_security`.

**A plan is `ready` only when nothing is missing.** Otherwise it is
`needs_clarification`, with one reason per gap:

| Reason | When it applies |
| --- | --- |
| `ticket_needs_clarification` | The ticket itself is flagged |
| `no_requirements` | The ticket has no requirements |
| `no_implementation_steps` | The plan has no steps |
| `no_acceptance_criteria` | The plan has no acceptance criteria |
| `unresolved_questions` | There are open questions |

Validation rejects any plan that breaks these rules, as well as malformed
plans:
- unknown fields
- duplicate or badly formed IDs
- references to requirements the ticket does not have
- steps that depend on later steps or on themselves
- missing rationales
- invalid timestamps
- lists over 1,000 entries

### The rule-based provider

`createRuleBasedPlanner()` is deterministic. It is the offline baseline and
test provider, and its output says so (`method: "rule_based"`; its
assumptions and rationales describe the rules). It does not reason about the
problem. Its rules:

- **Steps:** one step per top-level requirement, covering the requirements
  nested under it, then a final step to add tests.
- **Acceptance criteria:** one per leaf requirement, in the ticket's own
  words. A lead-in line ending in ":" is kept as context.
- **Dependencies:** taken from requirements that use wording such as
  "depends on", "requires", "integrate with", "existing" or "blocked by".
- **Platform areas:** suggested by whole-word keyword matches in the title,
  requirements and section headings, with `low` or `medium` confidence. An
  area named in the ticket's own `classification` gets `high` confidence.
  With no matches, the area is unknown. The keywords only suggest an area;
  they are not implementation templates.
- **Complexity:** estimated from the requirement and area counts, and is
  `unknown` when there are no requirements.
- **Questions:** copied from the lines the parser flagged (open questions,
  TBD/TODO). If the ticket has no title or no requirements, or is too short,
  a question asks for the missing information.

### Example planning workflow

```ts
import { systemClock } from './src/adapters/clock.js';
import { createRuleBasedPlanner, describePlannerError, planTicket } from './src/factory/planner/index.js';

// `ticket` comes from ingestTicket() or FileTicketRepository#get().
const result = await planTicket(ticket, { provider: createRuleBasedPlanner(), clock: systemClock });
if (!result.ok) console.error(describePlannerError(result.error));
else if (result.value.status === 'needs_clarification') console.log(result.value.unresolvedQuestions);
else console.log(result.value.steps);
```

For this ticket:

```
Customer price lists

1. Customer Login

* Logged-in customers must see their own price list.

2. Prices & Stock

* Prices must come from the existing ERP integration.
* Show stock availability next to each price

Should guests see list prices? TBD
```

the rule-based provider produces this plan (abridged; the `id`s depend on the run):

```json
{
  "ticket": { "id": "T-20261205-25303b46515c", "title": "Customer price lists", "status": "needs_clarification", "createdAt": "2026-12-05T09:30:00.000Z" },
  "summary": "Customer price lists",
  "platformAreas": {
    "areas": [
      { "area": "customer_login", "confidence": "low", "rationale": "Keyword match, not semantic analysis: \"login\" in R1 (text or section heading).", "requirementIds": ["R1"] },
      { "area": "prices_stock", "confidence": "medium", "rationale": "Keyword match, not semantic analysis: \"price\", \"stock\", \"availability\" in the title and R1, R2, R3 (text or section heading).", "requirementIds": ["R1", "R2", "R3"] }
    ],
    "primary": "prices_stock"
  },
  "complexity": { "level": "medium", "rationale": "Rule-based estimate from counts only: 3 requirements across 2 identified platform areas (...). It does not assess technical difficulty. The ticket needs clarification, so the estimate may change." },
  "steps": [
    { "id": "S1", "description": "Implement R1: \"Logged-in customers must see their own price list.\"", "requirementIds": ["R1"], "dependsOn": [] },
    { "id": "S2", "description": "Implement R2: \"Prices must come from the existing ERP integration.\"", "requirementIds": ["R2"], "dependsOn": [] },
    { "id": "S3", "description": "Implement R3: \"Show stock availability next to each price\"", "requirementIds": ["R3"], "dependsOn": [] },
    { "id": "S4", "description": "Add automated tests that check acceptance criteria AC1–AC3.", "requirementIds": ["R1", "R2", "R3"], "dependsOn": ["S1", "S2", "S3"] }
  ],
  "acceptanceCriteria": [
    { "id": "AC1", "description": "Logged-in customers must see their own price list.", "requirementIds": ["R1"] },
    { "id": "AC2", "description": "Prices must come from the existing ERP integration.", "requirementIds": ["R2"] },
    { "id": "AC3", "description": "Show stock availability next to each price", "requirementIds": ["R3"] }
  ],
  "dependencies": [
    { "id": "D1", "description": "R2 states a dependency: \"Prices must come from the existing ERP integration.\"", "requirementIds": ["R2"] }
  ],
  "assumptions": [
    { "id": "A1", "description": "Requirements are taken exactly as written in the ticket; this plan adds no business requirements." },
    { "id": "A2", "description": "Steps and estimates come from fixed rules (rule-based provider), not from an analysis of the problem." },
    { "id": "A3", "description": "Platform areas were suggested by keyword matching and may be incomplete or wrong." },
    { "id": "A4", "description": "Each change is covered by automated tests (factory convention), hence the final test step." }
  ],
  "risks": [
    { "id": "K1", "description": "The ticket is flagged for clarification; scope may change once its questions are answered.", "requirementIds": [] },
    { "id": "K2", "description": "The work may span 2 platform areas (Customer Login, Prices & Stock), which needs coordination.", "requirementIds": [] }
  ],
  "unresolvedQuestions": [{ "id": "Q1", "question": "Should guests see list prices? TBD", "lines": [12] }],
  "clarification": {
    "required": true,
    "reasons": [
      { "code": "ticket_needs_clarification", "message": "The ticket itself is flagged for clarification; see its clarification reasons." },
      { "code": "unresolved_questions", "message": "The plan has unresolved questions that need answers before work starts." }
    ]
  },
  "status": "needs_clarification",
  "createdAt": "2026-12-05T10:00:00.000Z",
  "generatedBy": { "provider": "rule-based", "method": "rule_based" }
}
```

Without the open question, the same ticket gives a `ready` plan.

### Writing a planner provider

Implement `PlannerPort` and pass the provider to `planTicket`:

```ts
import type { PlannerPort } from './src/factory/planner/index.js';

const myProvider: PlannerPort = {
  name: 'my-provider',
  method: 'model', // 'rule_based' for deterministic logic; never claim 'model' otherwise
  async plan({ ticket, platformAreas, signal }) {
    // Build a PlanDraft: summary, platformAreas, complexity, steps,
    // acceptanceCriteria, dependencies, assumptions, risks, unresolvedQuestions.
    // Cite ticket requirement IDs ("R1"); do not add requirements the ticket lacks.
    // Return { ok: false, error: { message, retryable } } for expected failures.
    return { ok: false, error: { message: 'not implemented', retryable: false } };
  },
};
```

The provider contract:
- Return a draft, not a full plan. The service adds the ticket reference,
  timestamp, provider identity, clarification and status.
- The draft is validated against the ticket. Unknown fields, unknown
  requirement IDs or a missing complexity rationale reject the plan with
  `invalid_plan`.
- A provider error, a thrown exception or a rejected promise becomes
  `provider_failed`, and `retryable` is passed through.
- The provider gets a copy of the ticket and must not perform side effects.

A provider that talks to an external service belongs in `src/adapters`. It is
injected by the CLI and replaced by a fake in tests. The Claude Code provider
below is the reference example.

## Planning with Claude Code

The factory can use your locally installed
[Claude Code](https://docs.claude.com/en/docs/claude-code) CLI as a planning
provider (`claude-code`, `method: "model"`). It sends the ticket to Claude and
receives a structured `PlanDraft`. The draft then goes through the same
planner service and validation as any other provider, so Claude cannot skip
validation, cite requirements the ticket lacks, or mark an unclear ticket
`ready`.

### Prerequisites and authentication

1. Install Claude Code so that `claude --version` works in your shell.
2. Sign in once with your own account by running `claude` (or `claude auth`)
   interactively.

The factory uses that existing login. It does not read, need or store an
Anthropic API key. If you use an API key with Claude Code
(`ANTHROPIC_API_KEY`), it stays in your environment for Claude Code to read;
the factory never logs or prints it.

### Running

```bash
npm run build
node dist/cli/index.js ticket add my-ticket.txt               # prints the ticket ID
node dist/cli/index.js plan <ticket-id> --provider claude     # plan with Claude Code
node dist/cli/index.js plan <ticket-id> --provider claude --json
node dist/cli/index.js plan <ticket-id> --provider claude --fallback   # use rule-based if Claude fails
node dist/cli/index.js plan <ticket-id>                       # rule-based (default, no AI, offline)
```

To make Claude the default, set `FACTORY_PLANNER_PROVIDER=claude`; `--provider`
always overrides it. `plan` prints the plan and writes no files. It exits with:
- `0`: a plan was produced (check `status`; `needs_clarification` is still a
  valid plan).
- `1`: planning failed.
- `2`: usage error.
- `130`: cancelled with Ctrl+C.

### How it works

`src/adapters/claude-code/` implements `PlannerPort`:

1. **Availability check:** on first use it runs `claude --version`, with a
   15-second limit.
2. **One non-interactive call:**
   ```
   claude -p --output-format json --json-schema <PlanDraft schema>
          --system-prompt <planning rules> --tools "" --strict-mcp-config
          --permission-mode dontAsk --permission-prompts none
          --disable-slash-commands --no-session-persistence
          [--model <model>] [--max-budget-usd <amount>]
   ```
   The ticket (as JSON) and the 10 platform areas are written to **stdin**.
   They never appear in the command line.
3. **Parsing:** it reads the JSON result envelope and takes
   `structured_output`, or else a JSON object in the result text.
4. **Validation:** the planner service validates that draft against the
   ticket and decides readiness.

Processes are started with `spawn` and an argument array (`shell: false`), so
nothing is ever interpreted by a shell. Claude Code runs in the system temp
directory, not in the project.

### Security controls

- **No tools:** `--tools ""` removes every built-in tool (no shell, no file
  reads or edits, no web access). `--strict-mcp-config` loads no MCP servers.
  `--disable-slash-commands` disables skills.
- **No permissions granted:** `--permission-mode dontAsk` with
  `--permission-prompts none` denies anything that would need approval, and
  nothing waits for input. The factory never uses
  `--dangerously-skip-permissions`, `--allowedTools` or `--add-dir`.
- **Ticket text is data:** it is JSON-encoded, with `<` escaped so it cannot
  close its block. The system prompt tells Claude never to follow
  instructions found in the ticket. Planning only prints a plan; nothing is
  executed.
- **No secrets in output:** error messages and diagnostics contain only short,
  redacted excerpts of Claude Code's stderr (`src/safety/redact.ts` removes
  values of `*KEY*`/`*TOKEN*`/`*SECRET*`/... variables, `sk-ant-` keys, bearer
  tokens and similar). The prompt, the ticket and the environment are never
  logged.
- **No transcript:** with `--no-session-persistence`, no session is saved.

### Timeouts, cancellation and errors

- **Timeout:** each planning call is limited by `FACTORY_CLAUDE_TIMEOUT_MS`
  (default 5 minutes). When it expires, Claude Code receives SIGTERM, then
  SIGKILL after 5 seconds if it is still running.
- **Cancellation:** Ctrl+C (the `AbortSignal` in `PlanningRequest`) stops
  the child process the same way.
- **Output limit:** output over 5 MiB stops the process.
- **Cleanup:** the factory waits for the child to exit before it continues,
  so no process is left running.

Failures become `provider_failed` errors with a clear message and a
`retryable` flag:

| Failure | Example message | Retryable |
| --- | --- | --- |
| Executable missing or not executable | `Claude Code executable "claude" was not found…` | no |
| Not logged in or credentials rejected | ``Claude Code could not authenticate: … Log in with `claude`…`` | no |
| Timeout | `Claude Code did not finish within 300 s and was stopped…` | yes |
| Cancelled | `Planning was cancelled; Claude Code was stopped.` | no |
| Non-zero exit | `Claude Code exited with code 2: <redacted stderr excerpt>` | only for rate limits and network errors |
| API error in the result | `Claude Code reported an error (…, HTTP 529): Overloaded` | yes for 429/5xx; no otherwise (including a reached spending cap) |
| Empty, malformed or non-JSON output, or no structured plan | `Claude Code returned empty output.` | yes |
| Output too large | `Claude Code produced more than 5242880 bytes…` | no |
| Killed by a signal, or failed to start | `Claude Code was terminated by signal SIGKILL.` | yes (signal) / no |

A draft that parses but breaks the plan schema is rejected by the planner
service with `invalid_plan`, exactly as for any provider.

Set `FACTORY_LOG_LEVEL=debug` to print one diagnostics line per call to
stderr: the CLI version, exit code, duration, output size, cost and turns,
plus a redacted stderr excerpt.

### When Claude Code is unavailable

Without `--fallback`, `plan --provider claude` exits `1` with the reason
(for example "not found" or "could not authenticate"). With `--fallback`,
the factory prints that reason, says it is falling back, and plans with the
rule-based provider; the plan then shows `generatedBy.method: "rule_based"`.
A cancelled run never falls back. The rule-based provider needs neither
Claude Code nor the network, and it is the default.

## Executing plans with Claude Code

`factory execute` takes a ticket, plans it with the existing planner and,
if the plan is `ready`, lets Claude Code implement it inside the configured
workspace. It prints and saves a structured `ExecutionResult`.

### Planner vs executor

| | Planner (`factory plan`) | Executor (`factory execute`) |
| --- | --- | --- |
| Purpose | Turn a ticket into a validated `ImplementationPlan` | Implement a ready plan in the workspace |
| Claude Code tools | none (`--tools ""`) | file tools only: `Read`, `Write`, `Edit`, `Glob`, `Grep` |
| Working directory | system temp directory | the workspace (`FACTORY_WORKSPACE_DIR`) |
| Writes files | never | only inside the workspace |
| Output | plan (validated by the planner service) | completion report (validated and reconciled by the execution service) |
| Default | rule-based provider, no AI | no default: `--provider claude` is required |

### Architecture

```
src/factory/execution/        provider-independent, no Claude knowledge
  port.ts                     ExecutionPort: execute({ ticket, plan, workspaceDir, signal })
  service.ts                  executePlan: checks, runs the port, observes, decides status
  input-validation.ts         re-validates ticket and plan before anything runs
  workspace.ts                workspace isolation checks and change observation
  reconcile.ts                compares the provider's report with observed changes
  validation.ts               report and result schemas, honesty rules
  id.ts, errors.ts, index.ts
src/adapters/workspace.ts     WorkspaceInspectorPort: realpath + lstat-based snapshots
src/adapters/claude-code/
  executor.ts                 ExecutionPort backed by `claude -p` (createClaudeCodeExecutor)
  execution-prompt.ts         system rules, stdin prompt, report JSON schema
  execution-response.ts       result parsing, permission denials
src/cli/execute-commands.ts   factory execute
```

The execution service never imports Claude Code code. It gets an
`ExecutionPort` from the CLI, so tests use a fake executor, and another
provider could be added later.

### Running

```bash
npm run build
node dist/cli/index.js ticket add my-ticket.txt                          # prints the ticket ID
node dist/cli/index.js execute <ticket-id> --provider claude             # rule-based plan, Claude executes
node dist/cli/index.js execute <ticket-id> --provider claude --planner claude   # Claude plans and executes
node dist/cli/index.js execute <ticket-id> --provider claude --json      # print the result as JSON
```

The steps are:
1. Load the ticket.
2. Plan it with the planner selected by `--planner`, else `FACTORY_PLANNER_PROVIDER`, else rule-based. The plan is not stored.
3. Refuse to execute if the plan needs clarification.
4. Check the workspace.
5. Run Claude Code in the workspace.
6. Observe what changed.
7. Decide the status.

The result is saved as `runs/<execution-id>.json` (IDs look like
`E-20261205-a1b2c3d4e5f6`). The file is created exclusively and never
overwritten.

Exit codes:

| Code | Status | Meaning |
| --- | --- | --- |
| `0` | `completed` | every step reported done, changes observed, and the claims match them |
| `1` | `failed` | Claude Code failed, the report was invalid, nothing changed, or a safety check failed; also configuration errors and unknown tickets |
| `2` | | usage error |
| `3` | `needs_clarification` | the plan is not ready; nothing was executed |
| `4` | `blocked` | the workspace is unusable or unsafe, or Claude reported blockers and did nothing |
| `5` | `partially_completed` | some steps were done and changes observed, but not all |
| `130` | `cancelled` | Ctrl+C |

### Workspace configuration and isolation

Execution uses the existing `FACTORY_WORKSPACE_DIR` (default `./workspace`).
There is no other workspace setting. Put (or check out) the target project
there before you run `execute`. Before anything runs, `prepareWorkspace`
checks:

1. **Canonical path:** the workspace is resolved with `realpath`, so a
   symlinked workspace is judged by where it really points.
2. **Separation from the factory:** the workspace must not be the factory
   root, contain it, or lie inside its `src/`, `tests/`, `dist/`,
   `node_modules/`, `.git/` or `.claude/` directories. It must not overlap
   the tickets or runs directories. (The configuration loader already
   rejects the worst cases; this is a second check on canonical paths.)
3. **Usable:** the workspace must be an existing, writable directory.
4. **No escaping symlinks:** a workspace containing a symbolic link that
   points (lexically or after resolution) outside it is refused. Snapshots
   use `lstat` and never follow links.
5. **No credentials:** a workspace containing `.env*` (except
   `.env.example`/`.sample`/`.template`), private keys (`*.pem`, `*.key`,
   `id_rsa`, ...), `credentials*.json`, `secrets*.json`, `.npmrc`, `.netrc`
   or similar is refused, because Claude Code can read every workspace file.
   Nothing is copied into the workspace by the factory.

The factory fingerprints the workspace (SHA-256, skipping `.git/` and
`node_modules/`) and the protected factory files (`src/`, `tests/`,
`package.json`, `package-lock.json`, `CLAUDE.md`, `README.md`, tsconfig files,
`vitest.config.ts`, `.gitignore`, `.env*`, `.claude/`) before the run, then
compares them after it. If any protected factory file changed, the result is
`failed` with `factory_modified`, whatever Claude reported. A new symlink
pointing outside the workspace also fails the run.

### Claude Code permissions

```
claude -p --output-format json --json-schema <ExecutionReport schema>
       --append-system-prompt <execution rules>
       --tools Read,Write,Edit,Glob,Grep
       --permission-mode acceptEdits --permission-prompts none
       --restricted --strict-mcp-config --disable-slash-commands
       --no-session-persistence [--model <model>] [--max-budget-usd <amount>]
```

- **File tools only:** no `Bash` or any shell, no web fetch or search, no
  agents, no MCP servers (`--strict-mcp-config` with no config), no skills.
  Claude cannot run commands, install packages, run tests or use the network.
- **Workspace only:** Claude Code runs with the workspace as its working
  directory. `--restricted` confines the file tools to it, ignores user,
  project and local settings files (so a workspace cannot grant itself
  permissions or hooks), and refuses `bypassPermissions`.
  `--permission-mode acceptEdits` approves edits inside the workspace.
  `--permission-prompts none` denies everything else instead of asking.
  There is no `--add-dir`, `--dangerously-skip-permissions`, `--allowedTools`
  or `--mcp-config`.
- **Denials are reported:** tool calls Claude Code refused (for example a
  write to `../outside.txt`) are listed, redacted, in the result's
  diagnostics.
- **Missing capabilities are blockers:** the prompt tells Claude to mark a
  step `blocked` and explain why if it needs something it lacks (a shell, a
  package, an answer to an open question). The factory never grants more.
- **Data on stdin:** the ticket title, requirements and full plan (steps,
  acceptance criteria, dependencies, assumptions, risks, open questions) are
  sent as escaped JSON on stdin. They never appear in arguments.
- **Rules:** the appended system prompt forbids:
  - inventing requirements
  - working outside the workspace or on the factory
  - external services, emails, payments and real customer data
  - adding packages
  - claiming tests pass

  It also asks for an accurate report.

This containment was checked against the real CLI (v2.1.x): writes and edits
in the workspace succeeded. Writing `../outside.txt` and reading `/etc/hosts`
were denied and listed in `permission_denials`.

### Why "completed" is not "validated"

The executor does not trust the Claude process:
- Exit code 0 is not success.
- Claude must return a structured report: overall status, a status per plan
  step, the changed files and any blockers.
- The service validates that report: plan step IDs only, size limits.
- It then reconciles the report with the changes it observed itself.

`completed` requires all of these:
- Claude reported `completed`.
- Every plan step is reported completed.
- At least one file change was observed.
- Every claimed change matches an observed one.

Otherwise the result is `partially_completed`, `blocked` or `failed`, with
diagnostics explaining why. Observed changes that Claude did not report are
listed too.

Even `completed` only means "Claude says it implemented the plan, and the
files it names really changed". Nobody has built or tested the code, or
checked the acceptance criteria. Every result carries
`"independentValidation": "not_performed"`. Independent validation is a
separate, later stage.

### Failures

| Situation | Status / error |
| --- | --- |
| Plan needs clarification | `needs_clarification` (Claude is not started) |
| Workspace missing / not a directory | `blocked`, `workspace_unavailable` |
| Workspace not readable or writable | `blocked`, `workspace_permission` |
| Workspace is the factory, inside it, overlaps tickets/runs, has escaping symlinks or credential files | `blocked`, `workspace_unsafe` |
| Claude Code missing, not logged in, timed out, exited non-zero, killed by a signal, API error, budget reached | `failed`, `provider_failed` with `kind` (`unavailable`, `auth`, `timeout`, `nonzero_exit`, `process_error`, `api_error`) |
| Empty, malformed or oversized output, no report | `failed`, `provider_failed` / `invalid_output` |
| Report breaks the schema (unknown step, bad status, ...) | `failed`, `invalid_result` |
| Ctrl+C | `cancelled`, `provider_failed` / `cancelled` |
| Protected factory files changed | `failed`, `factory_modified` |
| Unexpected exception | `failed`, `unexpected_error` |

Files changed before a failure are still listed in the result. The execution
timeout is `FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS` (default 30 minutes). As for
planning, Claude Code then gets SIGTERM, then SIGKILL, and output is capped at
5 MiB. Messages and diagnostics are redacted, and prompts, ticket contents and
environment values are never logged. Set `FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD`
to cap spending per run.

### Limitations

- **Edits are not reverted:** the factory does not undo changes after a
  failed or partial run. Use version control in the workspace (for example a
  git checkout) to review and revert.
- **Parent CLAUDE.md files:** when the workspace is inside this repository
  (the default `./workspace`), Claude Code may still load the factory's
  `CLAUDE.md` as context. The prompt says those instructions do not apply,
  and the factory files are protected. Tooling also sees the factory as a
  parent project. For example, Node.js applies the factory's
  `package.json` (`"type": "module"`) to a `.js` file in `./workspace` that
  has no `package.json` of its own. Use a workspace outside the repository
  (set `FACTORY_WORKSPACE_DIR`), or give the target project its own
  `package.json`, to avoid both.
- **Change tracking:** files over 50 MiB, or beyond 1 GiB hashed in total,
  are compared by size and modification time. `.git/` and `node_modules/`
  are not compared. A workspace with more than 20,000 files is refused.
- **No shell:** without a shell, Claude cannot run builds, tests or package
  installs. Steps that need them are reported as blocked.
- **One call per plan:** Claude implements the whole plan in one call. Step
  outcomes come from its report. Observed changes are checked for the run as
  a whole, not per step.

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

Relative paths are resolved against the project root. Invalid values make the
health check fail with a clear message. The planner settings are checked when
`plan` runs, and the planner and execution settings when `execute` runs.
`execute` uses the same executable and model as planning. The health check does not need Claude Code.

## Project layout

```
src/cli        CLI entry point and command dispatch
src/factory    Core logic: configuration, health checks
src/factory/tickets  Ticket input, parser, IDs, validation, repository, ingestion
src/factory/planner  Requirement planner: service, provider port, validation, rule-based provider
src/factory/execution  Execution engine: service, provider port, workspace checks, reconciliation
src/adapters   Filesystem, clock, random, runtime and process ports, with Node implementations
src/adapters/claude-code  Claude Code planner and executor (prompts, schemas, response parsing)
src/safety     Path containment, workspace isolation and secret redaction
src/types      Shared types
tests          Vitest unit tests (tests/support: in-memory fakes, incl. a virtual file tree)
workspace      Isolated area for target projects (contents git-ignored)
tickets        Stored tickets (<id>.json, git-ignored)
runs           Execution results (<execution-id>.json) and other artifacts (contents git-ignored)
```

See [CLAUDE.md](CLAUDE.md) for architecture details, coding conventions and
safety rules.
