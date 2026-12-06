# Executing plans with Claude Code

`factory execute` takes a ticket, plans it with the existing planner and,
if the plan is `ready`, lets Claude Code implement it inside the configured
workspace. It prints and saves a structured `ExecutionResult`.

## Planner vs executor

| | Planner (`factory plan`) | Executor (`factory execute`) |
| --- | --- | --- |
| Purpose | Turn a ticket into a validated `ImplementationPlan` | Implement a ready plan in the workspace |
| Claude Code tools | none (`--tools ""`) | file tools only: `Read`, `Write`, `Edit`, `Glob`, `Grep` |
| Working directory | system temp directory | the workspace (`FACTORY_WORKSPACE_DIR`) |
| Writes files | never | only inside the workspace |
| Output | plan (validated by the planner service) | completion report (validated and reconciled by the execution service) |
| Default | rule-based provider, no AI | no default: `--provider claude` is required |

## Architecture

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

## Running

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

## Workspace configuration and isolation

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
`package.json`, `package-lock.json`, `CLAUDE.md`, `README.md`, `docs/`, tsconfig files,
`vitest.config.ts`, `.gitignore`, `.env*`, `.claude/`) before the run, then
compares them after it. If any protected factory file changed, the result is
`failed` with `factory_modified`, whatever Claude reported. The workspace's
own git metadata (`.git/config`, `.git/hooks`, `.git/info`, `.git/HEAD`) and
Claude settings (`.claude/`) are fingerprinted as well; a change to them fails
the run with `workspace_metadata_modified`. A new symlink pointing outside the
workspace also fails the run.

## Claude Code permissions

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

## Why "completed" is not "validated"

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

## Failures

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

## Limitations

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

---

Back to the [README](../README.md).
