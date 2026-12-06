# Reporting

`factory report` combines everything the factory recorded about a ticket
into one report: the ticket, the executed plan, the safety decision, the
execution result and the independent validation report. It reads stored
records only. It never calls Claude Code, runs tests or tools, or touches the
workspace, so it costs nothing and can be run as often as you like.

## Architecture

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

## Report lifecycle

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

## Overall status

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

## Running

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

## Output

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

## Duration and cost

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

## Security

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

## Limitations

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

---

Back to the [README](../README.md).
