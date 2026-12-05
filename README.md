# PULS Software Factory

An AI-powered, ticket-driven software engineering automation system, built for
the PULS Software Factory Capability Test. This repository currently contains
the project foundation: a strict TypeScript CLI, configuration validation, a
health check, safety guardrails and a test suite.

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

A model-backed provider (planned for Ticket 4) belongs in `src/adapters`,
because it talks to an external service. It must be injected by the CLI and
replaced by a fake in tests. No model integration exists yet.

## Configuration

All settings are optional environment variables (see `.env.example`):

| Variable                | Default       | Notes                                   |
| ----------------------- | ------------- | --------------------------------------- |
| `FACTORY_WORKSPACE_DIR` | `./workspace` | Must not overlap `src/` or contain root |
| `FACTORY_TICKETS_DIR`   | `./tickets`   | Same rule                               |
| `FACTORY_RUNS_DIR`      | `./runs`      | Same rule                               |
| `FACTORY_LOG_LEVEL`     | `info`        | `debug`, `info`, `warn` or `error`      |

Relative paths are resolved against the project root. Invalid values make the
health check fail with a clear message.

## Project layout

```
src/cli        CLI entry point and command dispatch
src/factory    Core logic: configuration, health checks
src/factory/tickets  Ticket input, parser, IDs, validation, repository, ingestion
src/factory/planner  Requirement planner: service, provider port, validation, rule-based provider
src/adapters   Filesystem, clock, random and runtime ports, with Node implementations
src/safety     Path containment and workspace isolation guards
src/types      Shared types
tests          Vitest unit tests (tests/support: in-memory fakes)
workspace      Isolated area for target projects (contents git-ignored)
tickets        Stored tickets (<id>.json, git-ignored)
runs           Run logs and artifacts (contents git-ignored)
```

See [CLAUDE.md](CLAUDE.md) for architecture details, coding conventions and
safety rules.
