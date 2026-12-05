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
