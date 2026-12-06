# Planning

This page covers the requirement planner and its two providers: the deterministic rule-based provider and the Claude Code provider.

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

---

Back to the [README](../README.md).
