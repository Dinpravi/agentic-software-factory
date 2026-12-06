# Safety Engine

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

## Architecture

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

## Policy evaluation and decisions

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

## Ticket-level assessment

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

## Workspace protection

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

## Sensitive-file protection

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

## Claude Code restrictions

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

## Known limitations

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

## Running the safety tests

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

---

Back to the [README](../README.md).
