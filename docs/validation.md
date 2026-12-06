# Independent validation

`factory validate` checks what an execution left in the workspace. It does
**not** trust the execution report:
- Claude's claims (the report, its step statuses, "tests pass") are never
  used as evidence. Every result says `evidence.providerClaimsUsed: false`.
- Everything in a validation report comes from the validator's own
  inspection of the workspace, plus test runs it performed itself.

## Why execution success is not validation success

An execution result of `completed` means only that Claude says it
implemented the plan, and that the files it names really changed (see
[Why "completed" is not "validated"](execution.md#why-completed-is-not-validated)).
It says nothing about whether the code parses, whether tests exist or pass,
or whether the acceptance criteria hold.

Validation answers those questions with evidence. A ticket can therefore be
`completed` by execution and still `failed` or `not_verifiable` by
validation. Validation never marks a business requirement as satisfied
because a file exists.

## Architecture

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

## Running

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

## What is checked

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

## Test execution policy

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

## Acceptance criteria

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

### Acceptance-criteria evidence vs regression-test evidence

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

## Security limitations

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

---

Back to the [README](../README.md).
