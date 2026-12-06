# Tickets

The factory turns plain-text tickets into structured, validated ticket
objects and stores them as JSON.

## Input format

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

## How tickets are parsed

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

## How tickets are stored

Each ticket is a JSON file at `<tickets dir>/<id>.json`, where the tickets
directory is `./tickets` or `FACTORY_TICKETS_DIR`. Saving never overwrites:
the file is created with an exclusive create, so an existing ID fails with a
`duplicate` error. Reading a missing ID gives `not_found`. Listing skips
(and reports) files that are corrupt or fail validation, and ignores
non-ticket files such as `.gitkeep`.

Stored ticket files (`tickets/T-*.json`) are runtime data and are git-ignored.
Other files in `tickets/`, such as example plain-text inputs, are not ignored.

## Example usage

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

---

Back to the [README](../README.md).
