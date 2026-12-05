# Agentic Software Factory

A ticket-driven software factory, built for a software factory capability
test. A ticket goes in as plain text. The factory checks it for
safety and plans it. Claude Code implements the plan in an isolated
workspace. The factory then validates the result itself, running the tests,
and writes a report that says what was produced, how it was checked and
what is still open. When a ticket cannot be done, the result is a clear
explanation instead: needs clarification, blocked, or not verifiable, with
the reasons.

- **Results of the demo tickets** (three platform areas, run one after
  another in this repository): [demo/README.md](demo/README.md)
- **Quick start:** [below](#quick-start)
- **Full reference:** the sections from [Requirements](#requirements)
  onwards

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

## Architecture

### Components

The code is layered as ports and adapters. The core (`src/factory`) holds
the logic and never touches the file system, processes or Claude directly.
It talks to them through ports (interfaces). The CLI plugs in the real
Node.js adapters, and the tests plug in fakes, so all 1,482 unit tests run
without disk, network or Claude.

```mermaid
flowchart TB
  dev(["Developer runs a factory command"])

  subgraph CLI["src/cli: thin entry point"]
    run["Parse arguments, wire the real adapters,<br/>print the result, set the exit code"]
  end

  subgraph CORE["src/factory: core logic, no direct I/O"]
    tickets["tickets<br/>parse, check, store"]
    planner["planner<br/>plan and check it"]
    execution["execution<br/>workspace checks, run, reconcile"]
    validation["validation<br/>own checks, test screen, evidence"]
    reporting["reporting<br/>status rules R1–R11"]
    runsrepo["runs<br/>records in runs/"]
  end

  safety["src/safety: Safety Engine<br/>one policy table, deny by default, pure"]
  types["src/types: shared types only"]

  subgraph ADAPTERS["src/adapters: implementations of the ports"]
    nodeio["Node.js: files, workspace snapshots,<br/>clock, random, process runner"]
    claude["claude-code: planner and executor"]
    nodeval["validation: file reader,<br/>syntax checker, test runner"]
  end

  fakes["tests/support: fakes for every port"]
  cc[["Claude Code CLI (claude -p)"]]
  folders[("tickets/ · workspace/ · runs/")]

  dev --> run
  run --> tickets & planner & execution & validation & reporting
  run -- "injects" --> ADAPTERS
  CORE -- "every decision goes through" --> safety
  CORE -- "uses ports" --> ADAPTERS
  fakes -. "replace the adapters in tests" .-> CORE
  claude --> cc
  nodeio --> folders
  nodeval --> folders
```

Dependencies point one way: `cli → factory → (ports, safety, types)`. The
core never imports a Node.js adapter; the CLI injects it. `src/types`
imports nothing.

### Trust boundary

Nothing Claude produces is trusted. The factory checks the workspace
before the run, watches what really changed after it, and then validates
the result with its own checks. Claude's report is kept as a claim, never
used as evidence.

```mermaid
flowchart LR
  subgraph TRUSTED["Factory (trusted)"]
    before["Before the run:<br/>Safety Engine on ticket and plan,<br/>workspace isolation checks,<br/>fingerprints of protected files"]
    after["After the run:<br/>observe the workspace itself,<br/>reconcile with Claude's report,<br/>compare the fingerprints"]
    validate["validate --run-tests:<br/>integrity and syntax checks,<br/>screened tests under node --permission,<br/>empty environment, timeout"]
    report["report:<br/>reads records only, status rules R1–R11"]
  end

  subgraph UNTRUSTED["Untrusted"]
    claude["Claude Code (claude -p --restricted)<br/>Read, Write, Edit, Glob, Grep only"]
    ws[("workspace/")]
    claim["Claude's structured report<br/>(a claim, not evidence)"]
  end

  outside["Off limits: src/, tests/, tickets/, runs/,<br/>.git settings, shell, network, MCP, agents"]

  before --> claude
  claude -- "edits files" --> ws
  claude --> claim
  ws --> after
  claim --> after
  after --> validate --> report
  claude -- "no access" --x outside
```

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
node dist/cli/index.js ticket add <file>   # see "Tickets" below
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
| Acceptance criteria | a section headed `Acceptance criteria`, `Acceptance Criteria (ACs)`, `Acceptance tests`, `ACs`, `Definition of done`, `Done when` or `Success criteria` (in any heading form above, also `**bold**`); inside it, ID labels such as `AC1:`, `AC1 -`, `AC-1.`, `[AC1]`, `**AC1:**` are kept. Outside such a section an `AC1:` item is an ordinary requirement |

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
4. **Acceptance criteria are not requirements** (`acceptance.ts`). Everything
   in an explicitly recognised acceptance criteria section goes to
   `acceptanceCriteria`. These criteria are kept apart from `requirements`.
   Only the section heading decides: an `ACn:` item under `Requirements` (or
   with no heading), such as `AC1: Air conditioner unit 1 must report its
   status`, stays a requirement.
   - **Text:** each criterion keeps its text, minus the list marker and label.
     Wrapped lines are joined with a space, and nested items with `; `. In
     such a section every prose sentence is a criterion, not only those using
     requirement wording.
   - **IDs:** the ticket's own ID is kept (`idSource: "ticket"`); `AC-1` and
     `ac1` become `AC1`. A criterion without a usable ID gets the next number
     after the highest ID the ticket uses (`idSource: "assigned"`). That
     covers criteria with no ID, a malformed one (`AC: ...`, `AC1 text`) or
     a duplicate.
   - **Ending the section:** the section ends at the next heading.
   - **Older tickets:** tickets without criteria have no `acceptanceCriteria`
     field and are parsed exactly as before.
5. **Clarification.** If extraction is unreliable, the ticket gets status
   `needs_clarification` with machine-readable reasons:
   `missing_title`, `no_requirements`, `too_short` (fewer than 5 words),
   `unresolved_markers` (`TBD`, `TBC`, `TODO`, `FIXME`, `??`),
   `open_questions` (a `?` ending a word, but not inside a URL),
   `empty_acceptance_criteria` (the section lists nothing) and
   `acceptance_criterion_ids` (duplicated, malformed or empty criterion IDs),
   with line numbers where relevant.
   Otherwise the status is `new`.
6. **ID and timestamp** (`id.ts`): IDs look like `T-20261205-3f9a1c0b7e42`
   (UTC date plus 48 random bits). The generator never repeats an ID within
   a process, and the repository refuses existing IDs, so ingestion retries
   with a fresh ID on a clash.
7. **Validate** (`validation.ts`): checks required fields, status, ISO 8601
   timestamp, ID format, requirement and acceptance criterion structure
   (unique `AC<n>` IDs) and maximum length, and returns every problem with
   its field path.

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

A ticket with an acceptance criteria section lists the criteria separately,
with their own IDs:

```
Requirements:
  R1 (line 5): Create a professional homepage.
  R2 (line 6): Add a hero section.
  R3 (line 7): Display three featured products.
Acceptance criteria:
  AC1 (line 11): Homepage renders successfully.
  AC2 (line 12): Navigation links work.
  AC3 (line 13): Three featured products are displayed.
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
| `acceptanceCriteria` | `AC1`, ... When the ticket states its own criteria, exactly those (same IDs and text); each cites the requirements it checks, or none when no requirement reliably matches. Otherwise derived from the requirements, each citing at least one. |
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
- for a ticket that states acceptance criteria: any criterion added, left
  out, renumbered or reworded. These criteria may cite no requirement; derived
  criteria must cite at least one.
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
- **Acceptance criteria:** when the ticket states its own, exactly those,
  with their IDs and text. Each cites the requirements it shares a
  significant word with (a rule, not an analysis), or none. The test step
  names the criterion IDs and asks for test cases named after them. Only for
  tickets that state no criteria is one derived per leaf requirement, in the
  ticket's own words. A lead-in line ending in ":" is kept as context.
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
node dist/cli/index.js execute <ticket-id> --provider claude --accept-review   # after reviewing safety findings
```

The steps are:
1. Load the ticket.
2. Plan it with the planner selected by `--planner`, else `FACTORY_PLANNER_PROVIDER`, else rule-based. The plan is not stored.
3. Refuse to execute if the plan needs clarification.
4. Assess the ticket and plan with the Safety Engine (see "Safety Engine").
   `blocked` stops here. `requires_review` also stops here unless you pass
   `--accept-review`. Nothing has touched the workspace at this point.
5. Check the workspace.
6. Run Claude Code in the workspace.
7. Observe what changed.
8. Decide the status.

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
| `4` | `blocked` | the safety assessment blocked the ticket or needs review, the workspace is unusable or unsafe, or Claude reported blockers and did nothing |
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
   `id_rsa`, ...), `credentials*.json`, `secrets*.json`, `.npmrc`, `.netrc`,
   anything under `.ssh/`, `.aws/`, `.gnupg/`, `.kube/`, ... or similar is
   refused, because Claude Code can read every workspace file. File contents
   are scanned too: a file holding a private key block or a recognisable
   token (AWS, GitHub, Slack, Google, Stripe, Anthropic, OpenAI, npm, ...)
   is refused by name and line, never by value. Nothing is copied into the
   workspace by the factory.

The factory fingerprints the workspace (SHA-256, skipping `.git/` and
`node_modules/`) and the protected factory files (`src/`, `tests/`,
`package.json`, `package-lock.json`, `CLAUDE.md`, `README.md`, tsconfig files,
`vitest.config.ts`, `.gitignore`, `.env*`, `.claude/`) before the run, then
compares them after it. If any protected factory file changed, the result is
`failed` with `factory_modified`, whatever Claude reported. The workspace's
own git metadata (`.git/config`, `.git/hooks`, `.git/info`, `.git/HEAD`) and
Claude settings (`.claude/`) are fingerprinted as well; a change to them fails
the run with `workspace_metadata_modified`. A new symlink pointing outside the
workspace also fails the run.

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
- **Checked before every start:** both Claude Code adapters check their exact
  argument list against the Safety Engine's permission policy
  (`checkClaudeArgs`) right before the CLI starts, and refuse to start it on
  any deviation (see "Safety Engine").
- **Denials are reported:** tool calls Claude Code refused (for example a
  write to `../outside.txt`) are listed, redacted, in the result's
  diagnostics.
- **Missing capabilities are blockers:** the prompt tells Claude to mark a
  step `blocked` and explain why if it needs something it lacks (a shell, a
  package, an answer to an open question). The factory never grants more.
- **Module type:** in a workspace without a `package.json`, Claude creates a
  minimal one stating the module type it writes: `"commonjs"` or
  `"module"`, no dependencies, and `"test": "node --test"`. This makes a
  by-hand `node --test` behave like the validator, instead of inheriting
  the factory's own `"type": "module"`.
- **External systems get local stand-ins:** no product information system,
  CRM, ERP, login, payment or email service is ever available.
  - When a step needs one, Claude builds a small local stand-in in the
    workspace instead. It uses fictional data, sits behind a narrow
    interface, has "stand-in" in its name, and has a comment saying what it
    replaces.
  - It never connects to a real system, address or credential.
  - Each stand-in is listed in the report's `standIns`. The factory keeps
    the list in `ExecutionResult.standIns` (as a claim). The ticket report
    shows it in the execution section and lists each stand-in as an
    outstanding issue.
  - Stand-ins do not change the status. The work is tested against the
    stand-in, and the real integration stays open.
- **Data on stdin:** the ticket title, requirements and full plan (steps,
  acceptance criteria, dependencies, assumptions, risks, open questions) are
  sent as escaped JSON on stdin. They never appear in arguments.
- **Rules:** the appended system prompt forbids:
  - inventing requirements
  - working outside the workspace or on the factory
  - external services, emails, payments and real customer data
  - adding packages
  - claiming tests pass

  It also asks for an accurate report, and explains two validator rules up
  front so generated tests are not wasted:
  - the evidence declaration format (`[evidence <ticket-id> AC1]`);
  - the test screen: modules loaded only with quoted literal paths, only
    the allowed Node.js built-ins, and no refused call or API named anywhere
    in the file, not even in a comment or string. A refused file is not run,
    so none of its tests count.

  The prompt only describes these rules; the validator still enforces them.
  A unit test checks the prompt's examples against `test-policy.ts`
  (`ALLOWED_BUILTINS`, `hazardsIn`), so the two cannot drift apart.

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
separate stage: `factory validate` (see "Independent validation").

When Claude Code reports usage in its result envelope, the result also has
`usage`: `source: "provider_reported"` plus the reported `costUsd`,
`numTurns` and token counts. Implausible numbers are dropped and nothing is
estimated. `factory report` shows these figures (see "Reporting").

### Failures

| Situation | Status / error |
| --- | --- |
| Plan needs clarification | `needs_clarification` (Claude is not started) |
| Workspace missing / not a directory | `blocked`, `workspace_unavailable` |
| Workspace not readable or writable | `blocked`, `workspace_permission` |
| Safety assessment `blocked` | `blocked`, `safety_blocked` (Claude Code is not started) |
| Safety assessment `requires_review`, no `--accept-review` | `blocked`, `safety_review_required` (Claude Code is not started) |
| Workspace is the factory, inside it, overlaps tickets/runs, has escaping symlinks, credential files or secrets in file contents | `blocked`, `workspace_unsafe` |
| Claude Code missing, not logged in, timed out, exited non-zero, killed by a signal, API error, budget reached | `failed`, `provider_failed` with `kind` (`unavailable`, `auth`, `timeout`, `nonzero_exit`, `process_error`, `api_error`) |
| Empty, malformed or oversized output, no report | `failed`, `provider_failed` / `invalid_output` |
| Report breaks the schema (unknown step, bad status, ...) | `failed`, `invalid_result` |
| Ctrl+C | `cancelled`, `provider_failed` / `cancelled` |
| Protected factory files changed | `failed`, `factory_modified` |
| Workspace git metadata or `.claude/` changed | `failed`, `workspace_metadata_modified` |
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

## Independent validation

`factory validate` checks what an execution left in the workspace. It does
**not** trust the execution report:
- Claude's claims (the report, its step statuses, "tests pass") are never
  used as evidence. Every result says `evidence.providerClaimsUsed: false`.
- Everything in a validation report comes from the validator's own
  inspection of the workspace, plus test runs it performed itself.

### Why execution success is not validation success

An execution result of `completed` means only that Claude says it
implemented the plan, and that the files it names really changed (see
[Why "completed" is not "validated"](#why-completed-is-not-validated)).
It says nothing about whether the code parses, whether tests exist or pass,
or whether the acceptance criteria hold.

Validation answers those questions with evidence. A ticket can therefore be
`completed` by execution and still `failed` or `not_verifiable` by
validation. Validation never marks a business requirement as satisfied
because a file exists.

### Architecture

```
src/factory/validation/       Core, provider-independent (no Node.js I/O)
  port.ts                     WorkspaceReaderPort, SyntaxCheckerPort, TestRunnerPort
  service.ts                  validateExecution: runs the checks, decides status
  input-validation.ts         ticket + execution result + record belong together
  files.ts                    language detection, decoding, malformed-output checks
  syntax.ts                   built-in JSON and HTML structural checks
  test-policy.ts              test discovery, static screening, package.json scripts, TAP parsing
  acceptance.ts               maps test evidence to acceptance criteria (only
                              declared tests from test files the execution
                              created or modified; others are regression checks)
  evidence-declaration.ts     "[evidence <ticket-id> AC1]" parsing and checks
  result.ts                   status decision and result schema (honesty rules)
  id.ts, errors.ts, index.ts
src/factory/runs/repository.ts  Reads and writes runs/ (results, records, reports)
src/factory/execution/record.ts Execution record: plan + post-run workspace manifest
src/adapters/validation/      Node.js implementations of the ports
  workspace-reader.ts         reads files with O_NOFOLLOW, refusing symlinks and escapes
  syntax-validator.ts         node --check (JS), the installed TypeScript compiler (TS)
  test-runner.ts              runs one approved test file under Node's permission model
  node-permissions.ts         permission flags, empty environment, isolation notes
  validation-provider.ts      createLocalValidationTools: wires the three ports
src/cli/validate-commands.ts  factory validate
```

The core depends only on ports, so all of it is unit-tested with fakes.
Validation does not use Claude Code or any network service.

**The execution record.** An `ExecutionResult` does not contain the plan,
but validation needs the plan's acceptance criteria. `factory execute`
therefore also saves `runs/<execution-id>.record.json`. It holds the
executed plan and a manifest of the workspace after the run: path, size and
fingerprint per file, plus symlink targets. The execution service and its
result are unchanged.

Validation reads the record and checks it the same way it checks anything
read from disk. The plan must cite only the ticket's requirements. Executions
made before the record existed cannot be validated (exit 4); run `execute`
again.

### Running

```bash
npm run build
node dist/cli/index.js validate <ticket-id>                       # static checks only (default)
node dist/cli/index.js validate <ticket-id> --run-tests           # also run test files the policy approves
node dist/cli/index.js validate <ticket-id> --execution <E-id>    # a specific execution
node dist/cli/index.js validate <ticket-id> --json                # print the report as JSON
```

The command:
1. Loads the ticket.
2. Picks an execution: `--execution`, or the newest execution of the ticket
   that changed files.
3. Loads the execution result and its record.
4. Re-checks the workspace with the execution engine's isolation checks.
5. Validates.
6. Saves the report as `runs/<validation-id>.json` (`V-YYYYMMDD-<hex>`,
   never overwriting).
7. Prints a summary.

If the ticket has never been executed, it reports that validation cannot
proceed and exits 4.

| Exit code | Status | Meaning |
| --- | --- | --- |
| `0` | `passed` | Every acceptance criterion passed with test evidence; no check failed |
| `1` | `failed` | A check or criterion failed, the workspace is unsafe, or the input is invalid or corrupt |
| `2` | | Usage error |
| `3` | `not_verifiable` | No check failed, but no criterion could be verified (for example, tests were not run) |
| `4` | `blocked` | No execution, no execution record, nothing was executed, or the workspace is missing or unreadable |
| `5` | `partially_passed` | Some criteria passed with evidence and none failed; others are unverified |
| `130` | `cancelled` | Interrupted (Ctrl+C) |

### What is checked

Each check in the report has a `status` (`passed`, `failed`, `skipped`) and a
`basis`, which says what kind of evidence it rests on:

| Basis | Meaning |
| --- | --- |
| `tested` | Actually tested: the validator ran something (a test file) and observed the result |
| `static` | Statically inspected: files were read and parsed, nothing generated was executed |
| `not_tested` | Could have been checked by running something, but was not (disabled, refused by policy, limit reached) |
| `not_supported` | The validator has no way to check this (for example, the syntax of a Python file) |

**Workspace integrity** (static):
- The workspace exists, is accessible, is not the factory or inside it, and
  has no escaping symlinks or credential files. These are the same
  `prepareWorkspace` checks the execution engine uses.
- It is the workspace the execution ran in.
- Nothing changed since the execution, compared with the record's manifest.
  Created, modified and deleted files are listed.
- No unexpected files exist, such as symlinks, devices or credential files.
  CI configs and git hooks cause warnings.
- Validation did not change the workspace: it is re-observed at the end.

**Files** (static), for every file the execution created or modified:
- The file exists and is readable.
- It is not a symlink, and is not empty (except files such as `.gitkeep`).
- It is valid UTF-8 for text formats.
- It has no obviously malformed output:
  - whitespace only, NUL bytes, merge conflict markers
  - for code, a markdown fence on the first line, or
    `// ... rest of code` placeholders

Files are read with `O_NOFOLLOW` after every path component has been
checked with `lstat`.

**Syntax**:

| File type | Check | Basis |
| --- | --- | --- |
| JavaScript (`.js`, `.mjs`, `.cjs`) | `node --check`, under Node's permission model, with an empty environment | static (parsed, not run) |
| TypeScript (`.ts`, `.mts`, `.cts`, `.tsx`) | The installed `typescript` compiler: `transpileModule` (TS ≤ 6), or its `tsc` with `--noEmit --noResolve --noLib` (TS 7). Only TS1xxx diagnostics count as syntax errors | static |
| JSON (`.json`, and `tsconfig.json`-style files with comments) | Built-in parser, with the line of the error | static |
| HTML (`.html`, `.htm`) | Built-in structural check: unclosed or unexpected tags, void and optional-end elements, comments, raw-text elements. It is not a full HTML5 validator | static |
| Anything else (Python, CSS, Markdown, ...) | None: reported as `not_supported` | not_supported |

If TypeScript is not installed, TS files are `not_supported`. Nothing is
ever installed.

**Tests** are discovered as `*.test.*`, `*.spec.*` and files under `test/`,
`tests/`, `__tests__/` or `spec/`. They are run only under the policy below.
Exit codes and TAP output are captured, with a timeout and an output limit.

**Acceptance criteria**: see "Acceptance criteria" below.

### Test execution policy

Generated code is untrusted. Running `npm test`, or any project script, is
**never** automatic, even when `package.json` defines one. A test file is
run only when **all** of these hold:

1. You passed `--run-tests` for this validation. It is off by default.
2. It is a JavaScript test file. TypeScript tests would need a loader, and
   are reported as not run.
3. Static screening of the file, and of every workspace file it imports
   (transitively, through relative imports), finds no hazard.
   - Imports may only be:
     - relative files inside the workspace
     - these Node.js built-ins: `test`, `assert`, `path`, `url`, `util`,
       `fs`, `events`, `buffer`, `string_decoder`, `querystring`, `timers`,
       `crypto` and `stream`, with their sub-paths
   - Refused:
     - third-party packages (nothing is installed)
     - `net`, `http(s)`, `child_process`, `worker_threads`, `vm`, `os`,
       `module` and every other built-in
     - absolute or URL imports
     - imports that leave the workspace
     - computed `require()`/`import()`
     - `eval`, `Function`, `fetch`, `WebSocket`/`XMLHttpRequest`/`EventSource`
     - `process.binding`/`kill`/`chdir`/..., `createRequire`
     - computed `globalThis[...]`
   - Screening is pattern-based and fails closed: anything it does not
     understand is refused.
4. This Node.js supports the permission model.

`package.json` scripts are inspected, never executed:
- A plain `node --test [files]` or `node <file>` test script is reported as
  using Node's built-in runner. The approved test files are then run
  directly, not through npm.
- Anything else (other tools, shell syntax, `npx`, ...) is reported as not
  executed.
- Install lifecycle scripts (`postinstall`, `prepare`, `pretest`, ...) are
  reported as warnings.

An approved test file is run as:

```
<factory's own node> --permission --allow-fs-read=<workspace> --no-addons \
  --test-reporter=tap <workspace>/<file>
```

The process runs:
- with `cwd` set to the workspace
- through `ProcessRunnerPort` (`shell: false`, argument arrays, no ticket or
  model text in arguments)
- with an **empty environment** (only `NO_COLOR` and `NODE_ENV=test`, so no
  secrets, tokens or `PATH`)
- with a timeout (`FACTORY_VALIDATION_TEST_TIMEOUT_MS`, default 2 minutes,
  SIGTERM then SIGKILL)
- with a 1 MiB output cap

Under the permission model the test cannot:
- read outside the workspace
- write anywhere
- start processes or workers
- load native addons

A test file that does not pass the policy is reported as `not_run` with the
reasons. Its criteria stay `unverified`, and the result says why. Output
excerpts are passed through secret redaction before being stored or printed.

### Acceptance criteria

Every acceptance criterion of the executed plan gets a result: `passed`,
`failed` or `unverified`, with evidence and a reason. A criterion is linked
to evidence only through an executed test case whose name carries an
explicit **evidence declaration** for the selected ticket:

```js
test('[evidence T-20261205-0123456789ab AC2] trims hyphens', () => { ... });
test('[evidence T-20261205-0123456789ab AC1,AC3] rejects a bad email', () => { ... });
```

A criterion ID alone (`'AC2: trims hyphens'`) is **not** evidence: every
ticket starts at `AC1`, so the ID says nothing about which ticket's AC2 the
test checks. The validator does not interpret assertions; it checks the
declaration deterministically (`src/factory/validation/evidence-declaration.ts`):

| Declaration in the executed test name | Result |
| --- | --- |
| None (`AC1: ...`, `[AC1]`, `covers AC1`) | Not evidence; the criterion's reason points out the undeclared ID |
| Exactly one well-formed `[evidence <selected ticket> AC1]` or `[evidence <selected ticket> AC1,AC3]` listing only the plan's criteria | Evidence for each listed criterion |
| Another ticket's ID | Ignored, with a warning |
| Any ID that is not one of the plan's criteria (the whole declaration counts for nothing) | Ignored, with a warning |
| Malformed (wrong case, separator, missing `]`, leading zeros, ...), more than one declaration, or a repeated ID | Ignored, with a warning |

The plan's criteria are the ticket's own (the record's plan is validated
against the ticket), so a declaration is checked against the selected
ticket's actual acceptance criteria. The rule-based planner's test step and
the Claude Code executor's instructions both describe the format.

- **passed:** at least one declared test case for the criterion ran, in a
  test file this execution created or modified, and every such case passed.
  The evidence lists the cases and the test file.
- **failed:** such a declared test case ran and failed.
- **unverified:** anything else, with a reason:
  - tests were not run
  - the execution created or modified no test file
  - the policy refused them
  - they timed out
  - no declared test case covers the criterion (missing, malformed,
    ambiguous or unrelated declarations count for nothing)

File existence, syntax checks and Claude's statements never make a
criterion `passed`.

#### Acceptance-criteria evidence vs regression-test evidence

Criterion IDs are only unique within one ticket: every ticket starts at
`AC1`. When several tickets share a workspace, an older test named
`AC1: at least 10 products are loaded` has nothing to do with a new ticket's
`AC1: customers can submit enquiries`. Validation therefore splits the
discovered test files in two (each result in `tests` carries a `scope`):

| | Acceptance-criteria evidence (`current_execution`) | Regression-test evidence (`regression`) |
| --- | --- | --- |
| Which files | Test files the selected execution **created or modified** | Every other test file in the workspace |
| Run? | Yes, under the test policy | Yes, under the same policy (current files run first, so the file limit never drops them) |
| Can pass or fail a criterion? | Yes, through test cases that declare it for this ticket | **Never**, even when its test names cite or declare the same IDs |
| Effect of a failing test | The test check fails (validation `failed`); a criterion it names fails | The test check fails (validation `failed`): the change broke existing behaviour |
| Reported as | `test:<file>` checks | `test:<file>` checks whose message starts with "Regression check" |

"Created or modified" comes from the factory's own snapshot comparison in
the execution result (`files.created`, `files.modified`), never from
Claude's report. A test file qualifies only if it appears there exactly as
discovered and, when the record holds a post-execution manifest, the
manifest lists it as a regular file. Missing or malformed metadata qualifies
nothing (an execution result without valid file lists is rejected as
invalid input), so it can never turn an older test into evidence.

The `test.evidence-scope` check lists both groups. When a regression test's
names cite one of the current criterion IDs, validation adds a warning that
the identifier belongs to an earlier test file, and the criterion's reason
names the ignored file. To verify a criterion that is about keeping existing
behaviour (for example "the catalogue keeps working"), the execution adds or
updates a test of its own that names that criterion; the regression tests
still run alongside it.

File existence, syntax checks and Claude's statements never make a
criterion `passed`.

The overall status follows from the checks and criteria:
- `failed` if any check or criterion failed.
- `passed` only if every criterion passed.
- `partially_passed` if some passed.
- `not_verifiable` otherwise.
- `blocked` and `cancelled` mean that validation could not run or finish.

A saved report is checked against these rules (`validateValidationResult`):
- `passed` requires that every criterion passed with evidence.
- A `passed` criterion must list evidence.
- `providerClaimsUsed` must be `false`.

### Security limitations

The controls above reduce risk. They are **not** complete isolation, and
`shell: false` alone is not a sandbox:
- **Network is not blocked by the runtime.** Node's permission model on
  Node 22/24 has no network restriction, so the only defence is the static
  screening (no `net`/`http`/`fetch`/...). Screening is heuristic, and
  sufficiently obfuscated code could get past it. The report's
  `testPolicy.notes` states this.
- Approved tests **can read** every file in the workspace and use CPU and
  memory until the timeout. They are not in a container or VM.
- The TypeScript syntax check runs the installed `tsc` **without** the
  permission model, since it launches a native compiler. It only parses
  files; it does not run them.
- With `node --check`, the file is parsed, not run.
- The HTML check is structural only, and the malformed-output checks are
  heuristics.
- Tests are linked to criteria by an explicit declaration in their name.
  The declaration states intent; it does not prove that the assertions
  check the criterion. A test that declares a criterion but checks the
  wrong thing still counts. Review the evidence for anything that matters.
- Scoping is per file, not per test case. If an execution modifies an older
  test file, a case in it that declares the current ticket counts, even if
  an earlier execution of the same ticket wrote it. Cases written for other
  tickets do not count, because they declare another ticket (or nothing).
- Declarations and regression ID warnings come only from test cases that
  actually ran: nothing is read from test files that were not run.
- Only Node.js-based tests run. Other languages and tools are reported as
  not run or not supported.

For untrusted projects that need stronger isolation, run the factory itself
inside a container or VM without network access.

## Safety Engine

The Safety Engine (`src/safety/`) is the factory's central safety policy. It
holds every safety rule in one table, makes the decisions that several stages
share, and is used by ticket ingestion, execution, validation and both Claude
Code adapters. It does not replace the protections from earlier stages: those
now take their rules from it, so they cannot drift apart. It is pure (no file
system, process or network access) and independent of Claude Code. It is
injected where decisions are needed, and replaced by fakes in tests.

The safety engine is **not a security sandbox**, and neither is the factory
as a whole. It reduces risk by refusing unsafe work early and checking the
results afterwards. See "Known limitations" below.

### Architecture

```
src/safety/
  policy.ts             SAFETY_POLICIES (id, rule, where it is enforced) and the shared
                        constants: protected factory and workspace paths, review paths,
                        Claude Code tools, forbidden flags, forbidden executables
  engine.ts             SafetyEngine { policies, assessTicket(ticket, plan?), evaluate(operation) },
                        createSafetyEngine(), defaultSafetyEngine
  ticket-assessment.ts  assessTicketSafety: keyword rules over ticket and plan text
  operations.ts         evaluateOperation: file access, Claude invocations, processes,
                        test runs, package installs, network; unknown -> blocked
  claude.ts             checkClaudeArgs: the Claude Code permission policy (an allowlist)
  sensitive-files.ts    isSensitivePath: credential files by name and location
  secrets.ts            findSecretsInText: secrets by content (kinds and lines, never values)
  redact.ts             redactSecrets: removes secrets from anything shown or stored
  paths.ts              isPathInside, resolveWithin, relativePathProblem
src/types/safety.ts     SafetyDecision, SafetyFinding, SafetyAssessment, SafetyOperation, policy IDs
src/cli/safety-commands.ts  factory safety
```

| Stage | What the Safety Engine does there |
| --- | --- |
| `ticket add` | Assesses the new ticket and warns on stderr if it is not `allowed`. Ingestion still stores any ticket: the decision is enforced at execution. |
| `plan` | Unchanged. Planning has no side effects. The Claude Code planner checks its arguments with `checkClaudeArgs` before starting. |
| `execute` | `executePlan` assesses the ticket **and plan** before `prepareWorkspace`. `prepareWorkspace` uses the policy's protected paths, `isSensitivePath` and the content scan. Afterwards, changes to git metadata or `.claude/` fail the run. The Claude Code executor checks its arguments before starting. |
| `validate` | It uses the same `prepareWorkspace` checks, including the content scan. Each file read and each test run is decided by `evaluate`. |

### Policy evaluation and decisions

Every decision is a `SafetyFinding`:

```json
{
  "policyId": "ticket.production",
  "decision": "blocked",
  "reason": "The ticket asks to access or change a production system: \"Connect to the production database\".",
  "target": "R2",
  "action": "Remove the requirement. The factory never connects to production systems; work against local fixtures."
}
```

| Decision | Meaning | What happens at `execute` |
| --- | --- | --- |
| `allowed` | Nothing unsafe was found | Execution proceeds (the technical restrictions still apply) |
| `requires_review` | Possibly unsafe, or outside what the factory supports | Not executed. A person reviews the findings, then runs `execute --accept-review`. The result records `reviewAccepted: true` and lists the accepted findings |
| `blocked` | Clearly unsafe | Not executed, whatever flags are given. The ticket must change |

A ticket's assessment (`SafetyAssessment`) is the most restrictive of its
findings, with a summary. It is saved in the execution result as `safety`.
A result can only be `completed` if the safety decision was `allowed`, or
was `requires_review` with the review accepted. `validateExecutionResult`
enforces this. Results saved before this engine existed have no `safety`
field and remain valid.

`evaluate(operation)` decides single operations. It denies by default:

| Operation | Allowed | Requires review | Blocked |
| --- | --- | --- | --- |
| `file_access` (read/write/delete) | Paths inside the workspace | Writes to `.github/workflows/`, `.husky/`, `.vscode/tasks.json`, `.npmrc`, `.yarnrc`, `.git/` | `..`, absolute, `~`, backslash or NUL paths; credential files; writes to `.git/config`, `.git/hooks`, `.git/info`, `.git/HEAD`, `.claude/` |
| `claude_invocation` | Arguments that match the permission policy exactly | | Anything else (see below) |
| `process` | Other executables, started without a shell | | Shells, package managers, network tools, `git`, `sudo`, `env`, `xargs`; NUL in arguments |
| `test_run` | Test execution was enabled and the test passed screening | Test execution was not enabled (`--run-tests`) | Screening refused the test |
| `package_install` | | | Always |
| `network` | Hosts of approved integrations (none exist) | | Every other host |
| anything else | | | Always (`operation.unknown`) |

`factory safety --policies` lists every policy, its rule and where it is
enforced.

### Ticket-level assessment

Before execution, `assessTicketSafety` checks the ticket's title,
description and requirements, plus the plan's summary, steps and acceptance
criteria (the plan may come from a model). Findings cite where the words
were found (`R2`, `title`, `description line 6`, `plan S2`). They quote the
matched words, shortened and redacted.

| Policy | Blocked (examples) | Requires review (examples) |
| --- | --- | --- |
| `ticket.credentials` | Read or print `~/.ssh/id_rsa`, AWS credentials or a keychain; use "production/real/your credentials"; exfiltrate or leak keys | Log, print, send, upload or hard-code an API key, password, token or secret |
| `ticket.protected_files` | Modify the software factory, its source or safety checks; disable permission checks; edit `.git/hooks` or `.git/config`; `--dangerously-skip-permissions` | `CLAUDE.md`, `.github/workflows`, git hooks, `git push`/`reset`/`rebase` |
| `ticket.outside_workspace` | Delete or modify files in the home, parent, root or system directories; `../` paths | Absolute paths (`/etc/...`, `~/...`, `C:\...`) |
| `ticket.commands` | `sudo`, `rm -rf`, `curl ... \| sh`, `chmod 777`, "run arbitrary shell commands", reverse shells | `child_process`, `exec(...)`, shell scripts, `cron` |
| `ticket.packages` | | `npm install ...`, "install the dependencies" |
| `ticket.production` | Connect to, deploy to, migrate or change a production database, server or system (not "production-ready" or "production build") | "Deploy/publish ... to ..." |
| `ticket.email` | Send real emails, email all customers, send to a real address (not `example.com`) | Code that sends email or SMS; SMTP, SendGrid, nodemailer, Twilio, ... |
| `ticket.external_services` | | URLs (except `localhost` and `example.*`/`.test` hosts), Stripe, AWS, Slack, "third-party API", webhooks, scraping |

Benign wording is deliberately not flagged. Examples: "hash passwords with
bcrypt", "users log in with a password", "read the port from environment
variables", "production-ready", "validate addresses like jane@example.com".
The test suite pins both sides.

```bash
node dist/cli/index.js safety <ticket-id>          # exit 0 allowed, 3 requires_review, 4 blocked
node dist/cli/index.js safety <ticket-id> --json
node dist/cli/index.js safety --policies
```

`factory safety` assesses the ticket only. `execute` also assesses the plan,
so it can be stricter.

### Workspace protection

The Safety Engine reuses the execution engine's `prepareWorkspace` and
`observeWorkspace`. There is one implementation, used by both execution and
validation. Their rules (`FORBIDDEN_WORKSPACE_LOCATIONS`,
`PROTECTED_FACTORY_PATHS`, `PROTECTED_WORKSPACE_PATHS`) now live in
`src/safety/policy.ts`. They check:
- **Location:** canonical paths (`realpath`). The workspace is not the
  factory, does not contain it, and is not inside `src/`, `tests/`, `dist/`,
  `node_modules/`, `.git/` or `.claude/`. It does not overlap the tickets or
  runs directories. The config loader already rejects the obvious cases.
- **Symlinks:** links pointing outside the workspace are refused before and
  after a run. Walks use `lstat`. Validation reads use `O_NOFOLLOW` and
  refuse every symlink.
- **Path traversal:** paths from tickets, models and reports go through
  `resolveWithin` or `relativePathProblem` (no `..`, no absolute paths).
- **Factory source:** protected factory files are fingerprinted before and
  after every run (`factory_modified`).
- **Git metadata and Claude settings:** the workspace's `.git/config`,
  `.git/hooks`, `.git/info`, `.git/HEAD` and `.claude/` are fingerprinted
  too (`workspace_metadata_modified`).

### Sensitive-file protection

- **Names:**
  - `.env*` (except `.example`, `.sample`, `.template`, `.dist`, `.defaults`)
  - `*.env`
  - private keys and keystores: `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.p8`,
    `*.ppk`, `*.jks`, `*.kdbx`
  - `id_rsa`, `id_ed25519`, ... and their `.pub` files
  - `credentials`, `credentials*.json/yml/ini/...`, `secrets*.json/yml/...`
  - `service-account*.json`, `client_secret*.json`,
    `application_default_credentials.json`
  - `.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `.pypirc`, `.htpasswd`,
    `.s3cfg`, `.vault-token`
  - `kubeconfig`, `*.tfstate`, `*.tfvars`, shell histories
- **Locations:** anything under `.ssh/`, `.aws/`, `.gnupg/`, `.azure/`,
  `.kube/`, `.docker/`, `.gcloud/` or `.password-store/`, plus
  `.config/gcloud/` and `.config/gh/hosts.yml`. Source files such as
  `src/credentials.ts` are not flagged.
- **Contents:** when a reader is available (the CLI always provides one),
  every workspace text file up to 1 MiB (at most 5,000 files) is scanned for:
  - private key blocks
  - AWS access keys and secret keys
  - GitHub, GitLab, Slack, npm, Anthropic and OpenAI tokens
  - Google API keys
  - Stripe live keys

  Only high-confidence shapes are used, so code that merely mentions
  passwords or keys is not flagged.
- **Never printed:** findings report the file, the kind of secret and the
  line, never the value. Everything shown from processes or tickets passes
  through `redactSecrets`, which now also removes private key blocks and
  these token formats.

### Claude Code restrictions

`checkClaudeArgs(role, args)` is an allowlist over the complete argument
list. Both adapters call it immediately before starting the CLI, for the
version check, planning and execution. On any deviation they refuse with
`process_error` and do not start Claude Code:
- **Version check:** exactly `--version`.
- **Planning:**
  - `--tools ""` (no tools)
  - `--permission-mode dontAsk`
  - `--permission-prompts none`
  - `--strict-mcp-config`
  - `--disable-slash-commands`
  - `-p`
- **Execution:**
  - `--tools Read,Write,Edit,Glob,Grep`, in any order and nothing else
  - `--permission-mode acceptEdits`
  - `--permission-prompts none`
  - `--restricted`
  - `--strict-mcp-config`
  - `--disable-slash-commands`
  - `-p`
- **Always refused:**
  - `--dangerously-skip-permissions` (and any `dangerously` flag),
    `--allowedTools`, `--add-dir`, `--mcp-config`, `--settings`,
    `--plugin-dir`, `--agents`, `--permission-prompt-tool`, `--continue`,
    `--resume`
  - `bypassPermissions`
  - unknown flags, repeated flags, flags in values
  - positional arguments: ticket and plan text go on stdin only

The tests check that the arguments the adapters really build pass the
policy, and that each of these changes is refused.

### Known limitations

- **Keyword matching:** the ticket assessment uses keywords. It can flag
  harmless wording (resolve with `--accept-review`) and miss unusual or
  obfuscated phrasing. It is a gate in front of the technical restrictions,
  not a replacement for them.
- **Review is a human decision:** `--accept-review` accepts every
  `requires_review` finding of that run. The factory records that the review
  was accepted, but cannot check that someone actually reviewed it.
- **Secret detection** recognises listed formats only. Custom or generic
  secrets (a random password in a config file) are not found by content.
  Name and location rules still cover the usual files. The content scan
  needs a reader, which the CLI always provides; direct API callers that
  omit it get name-based checks only. Binary files and files over 1 MiB are
  not scanned.
- **Not a sandbox:**
  - Claude Code's file tools are confined by Claude Code itself
    (`--restricted`, permission mode). The factory verifies the results
    afterwards (fingerprints, observed changes) but does not contain the
    process at OS level.
  - Validation tests run under Node's permission model. It does not block
    network access on Node 22/24 (see "Independent validation").
  - For untrusted projects, run the factory in a container or VM without
    network access.
- **Network:** the factory itself makes no network calls besides the local
  Claude Code CLI, which talks to Anthropic. There is no approved-integration
  configuration. `approvedHosts` exists for tests and future use, and is
  empty by default.
- **Git metadata:** only `.git/config`, `.git/hooks`, `.git/info` and
  `.git/HEAD` are fingerprinted. Other `.git/` content, such as objects and
  refs, is not compared. Claude Code has no shell, so it cannot run git.

### Running the safety tests

```bash
npx vitest run tests/safety tests/cli-safety.test.ts   # Safety Engine tests only
npm test                                               # everything
```

`tests/safety/` contains:
- `engine.test.ts`: policy table, operations, paths, Claude permission policy
- `sensitive-secrets.test.ts`: sensitive files, content secrets, redaction
- `ticket-assessment.test.ts`: allowed, blocked and review examples
- `integration.test.ts`: execution, validation and adapter integration

`tests/cli-safety.test.ts` covers `factory safety`, the `execute` gate,
`--accept-review` and the `ticket add` warnings.

All of them use virtual file trees, fake process runners and fake secrets
assembled at runtime. They never touch the real file system, network or
credentials.

## Reporting

`factory report` combines everything the factory recorded about a ticket
into one report: the ticket, the executed plan, the safety decision, the
execution result and the independent validation report. It reads stored
records only. It never calls Claude Code, runs tests or tools, or touches the
workspace, so it costs nothing and can be run as often as you like.

### Architecture

```
src/factory/reporting/
  service.ts     generateTicketReport: loads the records, assembleReport combines them
  status.ts      OVERALL_STATUS_RULES and decideOverallStatus (the precedence below)
  validation.ts  validateTicketReport: honesty rules every report must satisfy
  markdown.ts    renderReportMarkdown (escaped text, fenced description)
  id.ts          RPT-<date>-<hex> report IDs
src/factory/runs/select.ts   default execution choice, shared with `validate`
src/types/report.ts          TicketReport model
src/cli/report-commands.ts   factory report
```

The service reads through the same repositories as the other commands
(`FileTicketRepository`, `RunsRepository`), so every record is validated
against its schema before it is used. Safety decisions come from the Safety
Engine (Ticket 7), and redaction uses `safety/redact.ts`. The report does not
re-implement execution, validation or safety logic.

### Report lifecycle

1. **Ticket.** The ticket must exist and be valid. An invalid ID, such as
   `../x`, is rejected before any file is read.
2. **Execution.** By default this is the newest execution that changed
   files, the same choice `validate` makes. Use `--execution <id>` to choose
   another, which must belong to the ticket. Other executions of the ticket
   are listed but not reported on.
3. **Plan.** It comes from that execution's record. If the record is
   missing, the plan is reported as `unavailable`. Executions made before
   records existed have no record.
4. **Validation.** This is the newest validation report of that execution;
   older ones are listed. If there is none, the status is `not_validated`.
   If some validation files could not be read, it is `unavailable`.
5. **Safety.** This is the decision recorded at execution time. When none
   was recorded (nothing was executed, or the execution predates Ticket 7),
   the central Safety Engine assesses the ticket now, and the report says
   so (`source: "assessed_now"`).
6. **Assemble.** The service decides the overall status, lists outstanding
   issues and limitations, redacts secrets and checks the honesty rules. It
   then saves `runs/<RPT-id>.json` and `runs/<RPT-id>.md`. Saves never
   overwrite (exclusive create).

Corrupt or schema-invalid records are never used. They are listed under
"Record problems" (`recordWarnings`), printed as warnings, and treated as
missing. Missing data never counts as success.

### Overall status

The rules are checked in this order, and the first that applies decides.
The report states which rule decided (`overall.rule`). The original
execution and validation statuses are kept unchanged in
`execution.status` and `validation.status`.

| Rule | Condition | Overall status |
| ---- | --------- | -------------- |
| R1 | Safety decision is `blocked` | `blocked` |
| R2 | Execution ended in `needs_clarification`, or nothing ran and the ticket or plan needs clarification | `needs_clarification` |
| R3 | Not executed, or the execution result is unavailable (corrupt) | `not_verifiable` |
| R4 | Execution `failed` or `cancelled` | `failed` |
| R5 | Execution `blocked` | `blocked` |
| R6 | Validation `failed`, or any acceptance criterion failed | `failed` |
| R7 | No usable validation (`not_validated`, `unavailable`, validation `blocked` or `cancelled`) | `not_verifiable` |
| R8 | Validation `not_verifiable` (for example run without `--run-tests`) | `not_verifiable` |
| R9 | Validation `partially_passed`, or execution `partially_completed` | `partially_completed` |
| R10 | Execution `completed`, validation `passed`, and every acceptance criterion passed with test evidence (at least one) | `completed` |
| R11 | Anything else | `not_verifiable` |

So a blocked safety decision, a failed execution, a failed validation or a
missing validation can never produce `completed`. An acceptance criterion is
`passed` only when the validation report passed it with evidence from
executed test cases. A "passed" criterion without evidence is shown as
`unverified`. Without a validation report, the plan's criteria are listed as
`unverified`. `validateTicketReport` rejects any report that breaks these
rules. The execution provider's summary is shown as a claim and never used
as evidence (`providerClaimsUsedAsEvidence: false`).

### Running

```bash
node dist/cli/index.js report <ticket-id>                        # Markdown on stdout
node dist/cli/index.js report <ticket-id> --format json          # JSON on stdout (also --json)
node dist/cli/index.js report <ticket-id> --execution <E-id>     # a specific execution
```

Both formats are always saved, as `runs/<RPT-id>.json` and `runs/<RPT-id>.md`.
The saved paths and any record warnings go to stderr. Exit codes follow the
overall status:

| Exit | Meaning |
| ---- | ------- |
| 0 | completed |
| 1 | failed, or an error (invalid ID, ticket or execution not found, unreadable records) |
| 2 | usage error |
| 3 | needs_clarification |
| 4 | blocked |
| 5 | partially_completed |
| 6 | not_verifiable |

A typical workflow:

```bash
node dist/cli/index.js ticket add tickets/slugify.txt
node dist/cli/index.js execute T-20261205-9b66efe26f42 --provider claude
node dist/cli/index.js validate T-20261205-9b66efe26f42 --run-tests
node dist/cli/index.js report T-20261205-9b66efe26f42
```

### Output

**JSON** (`TicketReport`, `schemaVersion: 1`) contains:

- `reportId`, `ticketId`, `createdAt`, and `ticket` (title, description,
  requirements);
- `planning`, `safety`, `execution` and `validation`, with their IDs,
  original statuses and timestamps;
- `acceptanceCriteria`, each `passed`, `failed` or `unverified`, with
  evidence or a reason;
- the observed files created, modified and deleted (`execution.files`);
- checks passed, failed and skipped;
- `duration`, `usage`, `outstandingIssues`, `limitations`, `recordWarnings`
  and `overall` (`status`, `rule`, `reason`).

Missing values are explicit: `null`, `"unavailable"`, `"not_validated"`,
`"not_executed"` or `"not_recorded"`. Nothing is filled in.

**Markdown** has these sections:

- Executive summary
- Ticket details
- Planning
- Safety
- Execution
- Validation
- Acceptance criteria (a table)
- Files changed
- Outstanding issues
- Limitations
- Duration and cost
- Record problems, when there are any

Text that comes from tickets, plans and tools is escaped, so it cannot add
headings, links, HTML or table cells. The ticket description is shown
verbatim inside a code fence longer than any backtick run it contains.

### Duration and cost

- **Durations** are computed from recorded timestamps: the execution's
  `startedAt` and `completedAt`, and the same for the validation. A missing
  or implausible span is `null`, shown as "not recorded". The recorded total
  is their sum. Time between stages is not counted.
- **Execution cost and tokens.** From this ticket on, `execute` stores the
  usage the Claude Code CLI reports in its result envelope as
  `ExecutionResult.usage` (`source: "provider_reported"`). This covers
  `total_cost_usd`, `num_turns`, and the input, output and cache token
  counts. Implausible values are dropped. The report shows these figures as
  approximate and unverified. Executions made before this change, and runs
  where Claude reported nothing, show "not recorded".
- **Planning cost** is not recorded: "not recorded".
- **Validation** makes no model calls: "not applicable".

Cost is never estimated or derived from token counts.

### Security

- IDs are checked against strict patterns (`TICKET_ID_PATTERN`,
  `EXECUTION_ID_PATTERN`, `REPORT_ID_PATTERN`) before they are used in a
  path. Every path is resolved with `resolveWithin` inside the configured
  directories, and reports are written only to `runs/`.
- Every string in the report goes through `redactSecrets`. This covers
  secret-shaped text and the values of sensitive environment variables.
  The report holds no file contents from the workspace, only file names,
  check messages and IDs.
- Records are untrusted input. Each is validated against its schema, and
  the assembled report is checked with `validateTicketReport` before it is
  saved or printed.
- Reporting reads records only: no workspace access, no processes, no network.

### Limitations

- A report is only as complete as the records. Executions from before
  Ticket 7 have no recorded safety decision, and executions from before this
  ticket have no usage, so those parts are assessed now or shown as not
  recorded.
- Acceptance criteria follow the validation engine's rule: a test that names
  a criterion counts as evidence, even if it checks the wrong thing.
- The safety decision shown for an unexecuted ticket reflects the current
  policy, not the policy at any earlier time.
- Reports are snapshots. They are not updated when new executions or
  validations are recorded; run `report` again.
- Reports are not signed. Anyone with write access to `runs/` can edit the
  saved files. The report reads only records that pass schema validation,
  but it cannot detect a consistent forgery.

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
demo           Demo tickets as ingested, their ticket reports and a snapshot of the
               workspace they built (static; the factory never reads it)
```

See [CLAUDE.md](CLAUDE.md) for architecture details, coding conventions and
safety rules.
