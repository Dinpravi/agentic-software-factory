# Ticket report: Demo 3 – Dedicated CRM Evidence Tests

Report `RPT-20261205-f42280dae79a` for ticket `T-20261205-21e3365a48f9`, created 2026-12-05T20:08:23.018Z.

## Executive summary

**Overall status: not_verifiable**. Validation found no failures but could not verify any acceptance criterion.

- Decided by rule R8: Validation could not verify any acceptance criterion (validation status not\_verifiable).
- Safety: allowed
- Execution: completed (`E-20261205-9593293a1c38`)
- Validation: not_verifiable (`V-20261205-22203edf368a`)
- Acceptance criteria: 0 passed, 0 failed, 22 unverified (of 22)
- Files changed: 1 created, 0 modified, 0 deleted
- Outstanding issues: 22

## Ticket details

- ID: `T-20261205-21e3365a48f9`
- Title: Demo 3 – Dedicated CRM Evidence Tests
- Status: new
- Created: 2026-12-05T19:01:34.467Z
- Needs clarification: no

**Requirements**

- R1: Create one new file: tests/leads-evidence.test.js.
- R2: Use the existing test framework (node:test and node:assert) and the public interfaces of the CRM modules.
- R3: Define any helpers the tests need inside the new file; do not import tests/leads.test.js.
- R4: Storage handling: test first-time enquiry submission with empty storage, preservation of existing valid leads, corrupted JSON, non-array stored values, malformed lead records, storage read failures, storage write failures, and safe refusal of operations when storage is invalid.
- R5: Status updates: test successful status updates, preservation of unrelated leads, refusal of unsafe updates, and handling of failed storage operations.
- R6: Enquiry page behaviour: load and run the real js/enquiry-page.js against a minimal fake browser environment, trigger a save that fails because existing storage is unreadable or corrupted, and check that clear user-facing feedback is shown without technical error details.
- R7: Dashboard behaviour: load and run the real js/leads-dashboard.js against a minimal fake browser environment, trigger a status update that cannot be saved, and check that appropriate feedback is shown, that the status selector is reset to the saved status, and that no technical error details are shown.
- R8: End-to-end CRM behaviour: test enquiry submission, lead listing, status updates, search and filtering through the real CRM module functions.
- R9: Fakes are allowed only for browser APIs (DOM and localStorage); the CRM functions under test must be the real modules.
- R10: Tests for AC11 and AC12 must load and run the real page script and trigger the failing action; matching the script’s source text is not evidence.
- R11: Every acceptance criterion must have at least one genuine test that verifies its stated behaviour.
- R12: Every new test case that provides acceptance evidence begins its name with an evidence declaration for this ticket, in the form “\[evidence \<NEW\_TICKET\_ID\> AC1\]” or, for several criteria, “\[evidence \<NEW\_TICKET\_ID\> AC1,AC2\]”, using the actual ticket ID supplied by the factory during execution.
- R13: Only declare criteria that the individual test genuinely verifies; do not declare a criterion merely because the test exercises related code.
- R14: Create only tests/leads-evidence.test.js.
- R15: Do not modify tests/leads.test.js, including the original Demo 3 AC1–AC8 tests.
- R16: Do not modify the catalogue or landing-page tests.
- R17: Do not add evidence declarations to existing tests.
- R18: Do not modify CRM application source files, HTML or CSS.
- R19: Keep all changes confined to tests/leads-evidence.test.js; leave every other repository file, configuration file and package metadata unchanged.
- R20: Do not introduce external dependencies.
- R21: Do not use network APIs, process APIs or eval.
- R22: Preserve all existing assertions and retain the current safety and validation behaviour.
- R23: Keep the acceptance criteria exactly as written: do not invent additional criteria or change their meaning.
- R24: If an acceptance criterion cannot be tested through the available interfaces, report it as blocked instead of changing application code.
- R25: Do not commit, merge or push changes.

**Description**

```text
Title: Demo 3 – Dedicated CRM Evidence Tests

Objective:
Create a dedicated test suite that provides explicit, traceable evidence for the verifiable CRM acceptance criteria from the previous Demo 3 follow-up ticket. The goal is to demonstrate the factory’s evidence-validation capability without changing the working CRM application.

Scope:

* Create one new file: tests/leads-evidence.test.js.
* Use the existing test framework (node:test and node:assert) and the public interfaces of the CRM modules.
* Define any helpers the tests need inside the new file; do not import tests/leads.test.js.

Test requirements:

* Storage handling: test first-time enquiry submission with empty storage, preservation of existing valid leads, corrupted JSON, non-array stored values, malformed lead records, storage read failures, storage write failures, and safe refusal of operations when storage is invalid.
* Status updates: test successful status updates, preservation of unrelated leads, refusal of unsafe updates, and handling of failed storage operations.
* Enquiry page behaviour: load and run the real js/enquiry-page.js against a minimal fake browser environment, trigger a save that fails because existing storage is unreadable or corrupted, and check that clear user-facing feedback is shown without technical error details.
* Dashboard behaviour: load and run the real js/leads-dashboard.js against a minimal fake browser environment, trigger a status update that cannot be saved, and check that appropriate feedback is shown, that the status selector is reset to the saved status, and that no technical error details are shown.
* End-to-end CRM behaviour: test enquiry submission, lead listing, status updates, search and filtering through the real CRM module functions.
* Fakes are allowed only for browser APIs (DOM and localStorage); the CRM functions under test must be the real modules.
* Tests for AC11 and AC12 must load and run the real page script and trigger the failing action; matching the script’s source text is not evidence.
* Every acceptance criterion must have at least one genuine test that verifies its stated behaviour.

Evidence declarations:

* Every new test case that provides acceptance evidence begins its name with an evidence declaration for this ticket, in the form “[evidence <NEW_TICKET_ID> AC1]” or, for several criteria, “[evidence <NEW_TICKET_ID> AC1,AC2]”, using the actual ticket ID supplied by the factory during execution.
* Only declare criteria that the individual test genuinely verifies; do not declare a criterion merely because the test exercises related code.

Acceptance criteria:

* AC1: Empty storage is distinguished from corrupted or unreadable existing storage.
* AC2: Missing storage data is treated as an empty list.
* AC3: Stored data is treated as invalid for write operations when reading storage fails, JSON parsing fails, the stored value is not an array, or an existing lead record is malformed.
* AC4: Malformed records are not silently discarded during write operations.
* AC5: The original stored value is preserved whenever storage is invalid.
* AC6: submitEnquiry does not overwrite existing corrupted or unreadable data.
* AC7: updateLeadStatus refuses to modify invalid stored data.
* AC8: A clear failure result is returned when storage cannot safely be read or updated.
* AC9: Normal first-time submissions succeed when storage is genuinely empty.
* AC10: All valid existing leads are preserved when adding or updating a lead.
* AC11: The enquiry page shows a clear, understandable error when an enquiry cannot be saved because existing storage is unreadable or corrupted.
* AC12: The dashboard shows failure feedback when a status update cannot be saved, and resets the status selector.
* AC13: Messages shown to users do not expose technical errors or stack traces.
* AC14: A first-time submission succeeds.
* AC15: A submission succeeds while preserving valid existing leads.
* AC16: Corrupted JSON in storage is not overwritten.
* AC17: A non-array stored value is not overwritten.
* AC18: Malformed lead records are not silently discarded during writes.
* AC19: Storage read failures do not overwrite data.
* AC20: Status updates refuse invalid storage.
* AC21: Storage write failures are reported.
* AC22: Existing CRM functionality keeps working: submission, listing, status updates, search and filtering.

Constraints:

* Create only tests/leads-evidence.test.js.
* Do not modify tests/leads.test.js, including the original Demo 3 AC1–AC8 tests.
* Do not modify the catalogue or landing-page tests.
* Do not add evidence declarations to existing tests.
* Do not modify CRM application source files, HTML or CSS.
* Keep all changes confined to tests/leads-evidence.test.js; leave every other repository file, configuration file and package metadata unchanged.
* Do not introduce external dependencies.
* Do not use network APIs, process APIs or eval.
* Preserve all existing assertions and retain the current safety and validation behaviour.
* Keep the acceptance criteria exactly as written: do not invent additional criteria or change their meaning.
* If an acceptance criterion cannot be tested through the available interfaces, report it as blocked instead of changing application code.
* Do not commit, merge or push changes.
```

## Planning

- Status: ready
- Generated by: rule-based (rule_based) at 2026-12-05T19:06:07.935Z
- Steps: 26; acceptance criteria: 22
- Summary: Demo 3 – Dedicated CRM Evidence Tests

## Safety

- Decision: **allowed** (recorded at execution)
- No unsafe request was found in the ticket or plan (keyword-based check; the technical restrictions still apply).

## Execution

- Execution: `E-20261205-9593293a1c38`, status **completed** (as recorded)
- Provider: claude-code
- Started: 2026-12-05T19:06:07.937Z; finished: 2026-12-05T19:09:59.898Z; duration: 3 min 52 s
- Steps completed: S1, S2, S3, S4, S5, S6, S7, S8, S9, S10, S11, S12, S13, S14, S15, S16, S17, S18, S19, S20, S21, S22, S23, S24, S25, S26; unfinished: none; failed: none; blocked: none
- Provider's summary (a claim, not evidence): Created tests/leads-evidence.test.js, the only file changed. It has 22 tests that use node:test and node:assert/strict against the real CRM modules (js/leads.js, js/enquiry-page.js, js/leads-dashboard.js). Only browser APIs are faked: localStorage (reads and writes can be made to fail) and a minimal DOM and window. The page scripts are loaded and run for real with require() against fake window/document globals, so no eval or vm is used. The tests trigger the real submit and change handlers. Every criterion AC1–AC22 is covered by at least one test whose name starts with an evidence declaration for T-20261205-21e3365a48f9. One extra test for refusing unsafe status updates (R5) carries no declaration because it does not verify a specific criterion. The tests could not be run here, so whether they pass is unknown.

## Validation

- Validation: `V-20261205-22203edf368a`, status **not_verifiable** (as recorded)
- Started: 2026-12-05T19:16:11.679Z; finished: 2026-12-05T19:16:11.859Z; duration: 180 ms
- Test execution: enabled
- Checks: 15 passed, 0 failed, 23 skipped (not verified)

**Skipped or unverified checks**

- `test:tests/leads-evidence.test.js` (not_tested): Not run: refused by the test policy (tests/leads-evidence.test.js uses require() with a computed argument).
- `acceptance:AC1` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC1, but they were not created or modified by this execution, so they count only as a regression check.
- `acceptance:AC2` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC2, but they were not created or modified by this execution, so they count only as a regression check.
- `acceptance:AC3` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC3, but they were not created or modified by this execution, so they count only as a regression check.
- `acceptance:AC4` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC4, but they were not created or modified by this execution, so they count only as a regression check.
- `acceptance:AC5` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC5, but they were not created or modified by this execution, so they count only as a regression check.
- `acceptance:AC6` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC6, but they were not created or modified by this execution, so they count only as a regression check.
- `acceptance:AC7` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/leads.test.js also names AC7, but it was not created or modified by this execution, so it counts only as a regression check.
- `acceptance:AC8` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/leads.test.js also names AC8, but it was not created or modified by this execution, so it counts only as a regression check.
- `acceptance:AC9` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC10` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC11` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC12` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC13` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC14` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC15` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC16` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC17` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC18` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC19` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC20` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC21` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- `acceptance:AC22` (not_tested): No test file created or modified by this execution was run, so there is no independent evidence for this criterion.

**Passed checks**

- `workspace.accessible` (static): <repo>/workspace exists and is an accessible directory.
- `workspace.isolation` (static): The workspace is separate from the factory source and its tickets and runs directories (canonical paths).
- `workspace.symlinks` (static): No symbolic link points outside the workspace.
- `workspace.credentials` (static): No credential files (.env, keys, .ssh/, ...) and no recognisable secrets in file contents are present.
- `workspace.since-execution` (static): The workspace is unchanged since the execution (all fingerprints match).
- `workspace.unexpected-files` (static): Every file the execution created is a regular file and none looks like a credential file.
- `file:tests/leads-evidence.test.js` (static): tests/leads-evidence.test.js exists, is readable and is not empty (35710 bytes).
- `syntax:tests/leads-evidence.test.js` (static): Parsed without syntax errors (node --check; the code was not run).
- `test.package-scripts` (static): Inspected, not executed: the "test" script uses Node.js directly; it is not executed as written, but approved test files are run by the factory's restricted runner ("test": "node --test tests/").
- `test.discovery` (static): Found 4 test file(s): tests/catalogue.test.js, tests/landing-page.test.js, tests/leads-evidence.test.js, tests/leads.test.js.
- `test.evidence-scope` (static): Acceptance-criteria evidence may come only from the 1 test file(s) this execution created or modified: tests/leads-evidence.test.js. 3 other test file(s) run only as regression checks and never count as acceptance evidence: tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js.
- `test:tests/catalogue.test.js` (tested): Regression check (not created or modified by this execution, never acceptance evidence): Ran and passed: exit code 0 (14/14 test cases passed).
- `test:tests/landing-page.test.js` (tested): Regression check (not created or modified by this execution, never acceptance evidence): Ran and passed: exit code 0 (6/6 test cases passed).
- `test:tests/leads.test.js` (tested): Regression check (not created or modified by this execution, never acceptance evidence): Ran and passed: exit code 0 (23/23 test cases passed).
- `workspace.unchanged-by-validation` (static): Validation changed no workspace or factory file (fingerprints before and after match).

**Warnings**

- tests/catalogue.test.js cites AC1, AC2, AC3, AC4, AC5, AC6 in its test names, but it was not created or modified by this execution: those identifiers belong to an earlier test file, so its results count only as regression checks, never as acceptance-criteria evidence for this ticket.
- tests/landing-page.test.js cites AC1, AC2, AC3, AC4, AC5, AC6 in its test names, but it was not created or modified by this execution: those identifiers belong to an earlier test file, so its results count only as regression checks, never as acceptance-criteria evidence for this ticket.
- tests/leads.test.js cites AC1, AC2, AC3, AC4, AC5, AC6, AC7, AC8 in its test names, but it was not created or modified by this execution: those identifiers belong to an earlier test file, so its results count only as regression checks, never as acceptance-criteria evidence for this ticket.

## Acceptance criteria

| ID | Status | Description | Evidence / reason |
| --- | --- | --- | --- |
| AC1 | *unverified* | Empty storage is distinguished from corrupted or unreadable existing storage. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC1, but they were not created or modified by this execution, so they count only as a regression check. |
| AC2 | *unverified* | Missing storage data is treated as an empty list. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC2, but they were not created or modified by this execution, so they count only as a regression check. |
| AC3 | *unverified* | Stored data is treated as invalid for write operations when reading storage fails, JSON parsing fails, the stored value is not an array, or an existing lead record is malformed. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC3, but they were not created or modified by this execution, so they count only as a regression check. |
| AC4 | *unverified* | Malformed records are not silently discarded during write operations. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC4, but they were not created or modified by this execution, so they count only as a regression check. |
| AC5 | *unverified* | The original stored value is preserved whenever storage is invalid. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC5, but they were not created or modified by this execution, so they count only as a regression check. |
| AC6 | *unverified* | submitEnquiry does not overwrite existing corrupted or unreadable data. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC6, but they were not created or modified by this execution, so they count only as a regression check. |
| AC7 | *unverified* | updateLeadStatus refuses to modify invalid stored data. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/leads.test.js also names AC7, but it was not created or modified by this execution, so it counts only as a regression check. |
| AC8 | *unverified* | A clear failure result is returned when storage cannot safely be read or updated. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/leads.test.js also names AC8, but it was not created or modified by this execution, so it counts only as a regression check. |
| AC9 | *unverified* | Normal first-time submissions succeed when storage is genuinely empty. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC10 | *unverified* | All valid existing leads are preserved when adding or updating a lead. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC11 | *unverified* | The enquiry page shows a clear, understandable error when an enquiry cannot be saved because existing storage is unreadable or corrupted. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC12 | *unverified* | The dashboard shows failure feedback when a status update cannot be saved, and resets the status selector. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC13 | *unverified* | Messages shown to users do not expose technical errors or stack traces. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC14 | *unverified* | A first-time submission succeeds. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC15 | *unverified* | A submission succeeds while preserving valid existing leads. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC16 | *unverified* | Corrupted JSON in storage is not overwritten. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC17 | *unverified* | A non-array stored value is not overwritten. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC18 | *unverified* | Malformed lead records are not silently discarded during writes. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC19 | *unverified* | Storage read failures do not overwrite data. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC20 | *unverified* | Status updates refuse invalid storage. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC21 | *unverified* | Storage write failures are reported. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |
| AC22 | *unverified* | Existing CRM functionality keeps working: submission, listing, status updates, search and filtering. | No test file created or modified by this execution was run, so there is no independent evidence for this criterion. |

## Files changed

- created `tests/leads-evidence.test.js`

## Outstanding issues

- AC1 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC1, but they were not created or modified by this execution, so they count only as a regression check.
- AC2 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC2, but they were not created or modified by this execution, so they count only as a regression check.
- AC3 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC3, but they were not created or modified by this execution, so they count only as a regression check.
- AC4 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC4, but they were not created or modified by this execution, so they count only as a regression check.
- AC5 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC5, but they were not created or modified by this execution, so they count only as a regression check.
- AC6 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/catalogue.test.js, tests/landing-page.test.js, tests/leads.test.js also name AC6, but they were not created or modified by this execution, so they count only as a regression check.
- AC7 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/leads.test.js also names AC7, but it was not created or modified by this execution, so it counts only as a regression check.
- AC8 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion. tests/leads.test.js also names AC8, but it was not created or modified by this execution, so it counts only as a regression check.
- AC9 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC10 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC11 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC12 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC13 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC14 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC15 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC16 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC17 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC18 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC19 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC20 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC21 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.
- AC22 unverified: No test file created or modified by this execution was run, so there is no independent evidence for this criterion.

## Limitations

- Acceptance criteria count as passed only through executed test cases that declare them; a test that declares a criterion but checks the wrong thing still counts.
- The execution provider's summary and step claims are reported as claims, never as evidence.
- The safety assessment is keyword-based; it is a gate in front of the technical restrictions, not proof that the ticket is safe.
- Cost and token figures are as reported by the Claude Code CLI for the execution call (approximate, not verified). Planning cost is not recorded.
- Durations are the recorded execution and validation times only; time between stages is not included.

## Duration and cost

- Execution duration: 3 min 52 s
- Validation duration: 180 ms
- Recorded total: 3 min 52 s
- Execution cost: $1.0784 (reported by the Claude Code CLI; approximate, not verified)
- Execution tokens: input 12, output 29,549, cache read 136,821, cache creation 57,503
- Execution turns: 10
- Planning cost: not recorded
- Validation cost: not applicable (runs locally, no model calls)

_The execution provider's claims are not used as evidence. Generated by the Agentic Software Factory reporting engine._
