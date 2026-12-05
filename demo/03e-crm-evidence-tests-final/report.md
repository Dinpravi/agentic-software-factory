# Ticket report: Demo 3 – Final Independent CRM Evidence Tests

Report `RPT-20261205-3921ecf0c479` for ticket `T-20261205-351a37cab453`, created 2026-12-05T20:08:23.102Z.

## Executive summary

**Overall status: completed**. All 22 acceptance criteria passed with test evidence.

- Decided by rule R10: The execution completed, validation passed, and every acceptance criterion passed with test evidence.
- Safety: allowed
- Execution: completed (`E-20261205-19066190eacc`)
- Validation: passed (`V-20261205-b6a35d213541`)
- Acceptance criteria: 22 passed, 0 failed, 0 unverified (of 22)
- Files changed: 1 created, 0 modified, 0 deleted
- Outstanding issues: 0

## Ticket details

- ID: `T-20261205-351a37cab453`
- Title: Demo 3 – Final Independent CRM Evidence Tests
- Status: new
- Created: 2026-12-05T19:26:06.961Z
- Needs clarification: no

**Requirements**

- R1: Create one new file, tests/leads-evidence-final.test.js, written fresh for this ticket.
- R2: Use tests/leads-evidence.test.js only as a reference for test scenarios and expected behaviour; do not modify, rename, replace or delete it.
- R3: Define all helpers and fakes inside the new file; do not import any other test file.
- R4: Use node:test and node:assert with the real CRM modules: js/leads.js, js/enquiry-page.js and js/leads-dashboard.js.
- R5: Literal-path loading of the page scripts:
- R6: Load the page scripts only through fixed literal paths written directly inside the require() and require.resolve() calls; never pass a variable, an expression or a joined path to either call. Each literal is the relative path from the tests folder to the script in the js folder, written in the same style used to load js/leads.js.
- R7: Add a helper resolvePageScript(name) that returns require.resolve with the literal path of js/enquiry-page.js when name is "enquiry-page.js", returns require.resolve with the literal path of js/leads-dashboard.js when name is "leads-dashboard.js", and throws an Error for any other name.
- R8: Add a helper resetPageScript(name) that deletes the entry for resolvePageScript(name) from require.cache, so the next load runs the real script again against fresh fakes.
- R9: Add a helper loadPageScript(name) that calls require with the literal path of js/enquiry-page.js when name is "enquiry-page.js", calls require with the literal path of js/leads-dashboard.js when name is "leads-dashboard.js", and throws an Error for any other name.
- R10: Permit only the two real page scripts js/enquiry-page.js and js/leads-dashboard.js; reject any other script name.
- R11: A page-test wrapper installs the fake window and document as globals, calls resetPageScript and loadPageScript, runs the test body, then calls resetPageScript and restores the previous globals in a finally block.
- R12: No comment or string in the new file may contain the word require directly followed by an opening parenthesis unless it is a call with a quoted literal path; describe the loader as "through loadPageScript (literal paths)".
- R13: Do not mention refused calls or APIs anywhere in the new file, including comments and strings: no eval, Function constructor, network APIs, process APIs or computed access to the global object.
- R14: Cover every one of the 22 acceptance criteria with at least one genuine test with meaningful assertions on real behaviour.
- R15: Storage scenarios: empty storage, missing data, corrupted JSON, a non-array stored value, malformed lead records, storage read failures and storage write failures, checking that invalid stored data is never overwritten and that clear failure results are returned.
- R16: Status update scenarios: a successful update, preservation of the other leads, refusal on invalid storage and a reported write failure.
- R17: Enquiry page: load and run the real js/enquiry-page.js against a minimal fake browser environment, fill the form with a fully valid enquiry, trigger its real submit handler while existing storage is unreadable or corrupted, and check that a clear, plain-language error is shown, that no technical error details appear, and that storage is unchanged.
- R18: Dashboard: load and run the real js/leads-dashboard.js against a minimal fake browser environment, trigger its real status change handler while the stored data is valid but saving fails, and check that failure feedback is shown, that the re-rendered status selector shows the saved status again, and that no technical error details appear.
- R19: End-to-end: through the real CRM module functions, test enquiry submission, lead listing, status updates, search and filtering.
- R20: Fakes are allowed only for browser APIs (DOM and localStorage); the CRM functions under test must be the real modules.
- R21: Every test that provides acceptance evidence begins its name with an evidence declaration for this ticket, using this ticket's own ID as supplied by the factory during execution, in the form "\[evidence \<ticket-id\> AC1\]" or "\[evidence \<ticket-id\> AC1,AC2\]".
- R22: Never use the ID T-20261205-21e3365a48f9 or any other ticket's ID in the new file.
- R23: Declare only the criteria that the individual test genuinely verifies.
- R24: Create only tests/leads-evidence-final.test.js; leave every other file unchanged, including tests/leads-evidence.test.js, tests/leads.test.js and the catalogue and landing-page tests.
- R25: Do not modify CRM application source files, HTML or CSS.
- R26: Keep all changes confined to tests/leads-evidence-final.test.js; leave every other repository file, configuration file and package metadata unchanged.
- R27: The new file must pass the current test screening exactly as it stands today.
- R28: Do not introduce external dependencies.
- R29: Keep the acceptance criteria exactly as written: do not invent additional criteria or change their meaning.
- R30: If a requirement cannot be met through the file tools, report it as blocked instead of changing other files.
- R31: Do not commit, merge or push changes.

**Description**

```text
Title: Demo 3 – Final Independent CRM Evidence Tests

Context:
Ticket T-20261205-21e3365a48f9 created tests/leads-evidence.test.js (execution E-20261205-9593293a1c38). Validation V-20261205-22203edf368a was not_verifiable because the test screening refused to run that file: withPageScript() passes a variable path to require() and require.resolve(), and a doc comment in the file contains the word require directly followed by an opening parenthesis ("script with require (no eval)"). The screening reads comments and strings as well as code. This ticket creates a new, independent test file that provides evidence for the same 22 acceptance criteria and passes the current test screening.

Requirements:

New test file:
- Create one new file, tests/leads-evidence-final.test.js, written fresh for this ticket.
- Use tests/leads-evidence.test.js only as a reference for test scenarios and expected behaviour; do not modify, rename, replace or delete it.
- Define all helpers and fakes inside the new file; do not import any other test file.
- Use node:test and node:assert with the real CRM modules: js/leads.js, js/enquiry-page.js and js/leads-dashboard.js.

Literal-path loading of the page scripts:
- Load the page scripts only through fixed literal paths written directly inside the require() and require.resolve() calls; never pass a variable, an expression or a joined path to either call. Each literal is the relative path from the tests folder to the script in the js folder, written in the same style used to load js/leads.js.
- Add a helper resolvePageScript(name) that returns require.resolve with the literal path of js/enquiry-page.js when name is "enquiry-page.js", returns require.resolve with the literal path of js/leads-dashboard.js when name is "leads-dashboard.js", and throws an Error for any other name.
- Add a helper resetPageScript(name) that deletes the entry for resolvePageScript(name) from require.cache, so the next load runs the real script again against fresh fakes.
- Add a helper loadPageScript(name) that calls require with the literal path of js/enquiry-page.js when name is "enquiry-page.js", calls require with the literal path of js/leads-dashboard.js when name is "leads-dashboard.js", and throws an Error for any other name.
- Permit only the two real page scripts js/enquiry-page.js and js/leads-dashboard.js; reject any other script name.
- A page-test wrapper installs the fake window and document as globals, calls resetPageScript and loadPageScript, runs the test body, then calls resetPageScript and restores the previous globals in a finally block.

Comments and strings:
- No comment or string in the new file may contain the word require directly followed by an opening parenthesis unless it is a call with a quoted literal path; describe the loader as "through loadPageScript (literal paths)".
- Do not mention refused calls or APIs anywhere in the new file, including comments and strings: no eval, Function constructor, network APIs, process APIs or computed access to the global object.

Test coverage:
- Cover every one of the 22 acceptance criteria with at least one genuine test with meaningful assertions on real behaviour.
- Storage scenarios: empty storage, missing data, corrupted JSON, a non-array stored value, malformed lead records, storage read failures and storage write failures, checking that invalid stored data is never overwritten and that clear failure results are returned.
- Status update scenarios: a successful update, preservation of the other leads, refusal on invalid storage and a reported write failure.
- Enquiry page: load and run the real js/enquiry-page.js against a minimal fake browser environment, fill the form with a fully valid enquiry, trigger its real submit handler while existing storage is unreadable or corrupted, and check that a clear, plain-language error is shown, that no technical error details appear, and that storage is unchanged.
- Dashboard: load and run the real js/leads-dashboard.js against a minimal fake browser environment, trigger its real status change handler while the stored data is valid but saving fails, and check that failure feedback is shown, that the re-rendered status selector shows the saved status again, and that no technical error details appear.
- End-to-end: through the real CRM module functions, test enquiry submission, lead listing, status updates, search and filtering.
- Fakes are allowed only for browser APIs (DOM and localStorage); the CRM functions under test must be the real modules.

Evidence declarations:
- Every test that provides acceptance evidence begins its name with an evidence declaration for this ticket, using this ticket's own ID as supplied by the factory during execution, in the form "[evidence <ticket-id> AC1]" or "[evidence <ticket-id> AC1,AC2]".
- Never use the ID T-20261205-21e3365a48f9 or any other ticket's ID in the new file.
- Declare only the criteria that the individual test genuinely verifies.

Acceptance criteria:
- AC1: Empty storage is distinguished from corrupted or unreadable existing storage.
- AC2: Missing storage data is treated as an empty list.
- AC3: Stored data is treated as invalid for write operations when reading storage fails, JSON parsing fails, the stored value is not an array, or an existing lead record is malformed.
- AC4: Malformed records are not silently discarded during write operations.
- AC5: The original stored value is preserved whenever storage is invalid.
- AC6: submitEnquiry does not overwrite existing corrupted or unreadable data.
- AC7: updateLeadStatus refuses to modify invalid stored data.
- AC8: A clear failure result is returned when storage cannot safely be read or updated.
- AC9: Normal first-time submissions succeed when storage is genuinely empty.
- AC10: All valid existing leads are preserved when adding or updating a lead.
- AC11: The enquiry page shows a clear, understandable error when an enquiry cannot be saved because existing storage is unreadable or corrupted.
- AC12: The dashboard shows failure feedback when a status update cannot be saved, and resets the status selector.
- AC13: Messages shown to users do not expose technical errors or stack traces.
- AC14: A first-time submission succeeds.
- AC15: A submission succeeds while preserving valid existing leads.
- AC16: Corrupted JSON in storage is not overwritten.
- AC17: A non-array stored value is not overwritten.
- AC18: Malformed lead records are not silently discarded during writes.
- AC19: Storage read failures do not overwrite data.
- AC20: Status updates refuse invalid storage.
- AC21: Storage write failures are reported.
- AC22: Existing CRM functionality keeps working: submission, listing, status updates, search and filtering.

Constraints:
- Create only tests/leads-evidence-final.test.js; leave every other file unchanged, including tests/leads-evidence.test.js, tests/leads.test.js and the catalogue and landing-page tests.
- Do not modify CRM application source files, HTML or CSS.
- Keep all changes confined to tests/leads-evidence-final.test.js; leave every other repository file, configuration file and package metadata unchanged.
- The new file must pass the current test screening exactly as it stands today.
- Do not introduce external dependencies.
- Keep the acceptance criteria exactly as written: do not invent additional criteria or change their meaning.
- If a requirement cannot be met through the file tools, report it as blocked instead of changing other files.
- Do not commit, merge or push changes.

```

## Planning

- Status: ready
- Generated by: rule-based (rule_based) at 2026-12-05T19:26:48.773Z
- Steps: 26; acceptance criteria: 22
- Summary: Demo 3 – Final Independent CRM Evidence Tests

## Safety

- Decision: **allowed** (recorded at execution)
- No unsafe request was found in the ticket or plan (keyword-based check; the technical restrictions still apply).

## Execution

- Execution: `E-20261205-19066190eacc`, status **completed** (as recorded)
- Provider: claude-code
- Started: 2026-12-05T19:26:48.776Z; finished: 2026-12-05T19:29:03.535Z; duration: 2 min 15 s
- Steps completed: S1, S2, S3, S4, S5, S6, S7, S8, S9, S10, S11, S12, S13, S14, S15, S16, S17, S18, S19, S20, S21, S22, S23, S24, S25, S26; unfinished: none; failed: none; blocked: none
- Provider's summary (a claim, not evidence): Created tests/leads-evidence-final.test.js, a new self-contained node:test/node:assert test file. It runs the real js/leads.js, js/enquiry-page.js and js/leads-dashboard.js; only the DOM and localStorage are faked, and all fakes are defined in the file. Page scripts are loaded only through literal paths, using the resolvePageScript, resetPageScript and loadPageScript helpers and a withPage wrapper. Tests carry evidence declarations for ticket T-20261205-351a37cab453 and together cover AC1–AC22. No other file was changed. The tests were not run because no command execution is available, so it is not confirmed that they pass or that the file passes the test screening.

## Validation

- Validation: `V-20261205-b6a35d213541`, status **passed** (as recorded)
- Started: 2026-12-05T19:31:30.372Z; finished: 2026-12-05T19:31:30.579Z; duration: 207 ms
- Test execution: enabled
- Checks: 38 passed, 0 failed, 1 skipped (not verified)

**Skipped or unverified checks**

- `test:tests/leads-evidence.test.js` (not_tested): Regression check (not created or modified by this execution, never acceptance evidence): Not run: refused by the test policy (tests/leads-evidence.test.js uses require() with a computed argument).

**Passed checks**

- `workspace.accessible` (static): <repo>/workspace exists and is an accessible directory.
- `workspace.isolation` (static): The workspace is separate from the factory source and its tickets and runs directories (canonical paths).
- `workspace.symlinks` (static): No symbolic link points outside the workspace.
- `workspace.credentials` (static): No credential files (.env, keys, .ssh/, ...) and no recognisable secrets in file contents are present.
- `workspace.since-execution` (static): The workspace is unchanged since the execution (all fingerprints match).
- `workspace.unexpected-files` (static): Every file the execution created is a regular file and none looks like a credential file.
- `file:tests/leads-evidence-final.test.js` (static): tests/leads-evidence-final.test.js exists, is readable and is not empty (33067 bytes).
- `syntax:tests/leads-evidence-final.test.js` (static): Parsed without syntax errors (node --check; the code was not run).
- `test.package-scripts` (static): Inspected, not executed: the "test" script uses Node.js directly; it is not executed as written, but approved test files are run by the factory's restricted runner ("test": "node --test tests/").
- `test.discovery` (static): Found 5 test file(s): tests/catalogue.test.js, tests/landing-page.test.js, tests/leads-evidence-final.test.js, tests/leads-evidence.test.js, tests/leads.test.js.
- `test.evidence-scope` (static): Acceptance-criteria evidence may come only from the 1 test file(s) this execution created or modified: tests/leads-evidence-final.test.js. 4 other test file(s) run only as regression checks and never count as acceptance evidence: tests/catalogue.test.js, tests/landing-page.test.js, tests/leads-evidence.test.js, tests/leads.test.js.
- `test:tests/leads-evidence-final.test.js` (tested): Ran and passed: exit code 0 (21/21 test cases passed).
- `test:tests/catalogue.test.js` (tested): Regression check (not created or modified by this execution, never acceptance evidence): Ran and passed: exit code 0 (14/14 test cases passed).
- `test:tests/landing-page.test.js` (tested): Regression check (not created or modified by this execution, never acceptance evidence): Ran and passed: exit code 0 (6/6 test cases passed).
- `test:tests/leads.test.js` (tested): Regression check (not created or modified by this execution, never acceptance evidence): Ran and passed: exit code 0 (23/23 test cases passed).
- `acceptance:AC1` (tested): An executed test declaring evidence for AC1 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC2` (tested): An executed test declaring evidence for AC2 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC3` (tested): An executed test declaring evidence for AC3 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC4` (tested): An executed test declaring evidence for AC4 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC5` (tested): An executed test declaring evidence for AC5 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC6` (tested): An executed test declaring evidence for AC6 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC7` (tested): An executed test declaring evidence for AC7 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC8` (tested): An executed test declaring evidence for AC8 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC9` (tested): An executed test declaring evidence for AC9 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC10` (tested): An executed test declaring evidence for AC10 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC11` (tested): An executed test declaring evidence for AC11 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC12` (tested): An executed test declaring evidence for AC12 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC13` (tested): An executed test declaring evidence for AC13 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC14` (tested): An executed test declaring evidence for AC14 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC15` (tested): An executed test declaring evidence for AC15 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC16` (tested): An executed test declaring evidence for AC16 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC17` (tested): An executed test declaring evidence for AC17 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC18` (tested): An executed test declaring evidence for AC18 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC19` (tested): An executed test declaring evidence for AC19 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC20` (tested): An executed test declaring evidence for AC20 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC21` (tested): An executed test declaring evidence for AC21 passed. The test was generated with the code, so review that it really checks the criterion.
- `acceptance:AC22` (tested): An executed test declaring evidence for AC22 passed. The test was generated with the code, so review that it really checks the criterion.
- `workspace.unchanged-by-validation` (static): Validation changed no workspace or factory file (fingerprints before and after match).

**Warnings**

- tests/catalogue.test.js cites AC1, AC2, AC3, AC4, AC5, AC6 in its test names, but it was not created or modified by this execution: those identifiers belong to an earlier test file, so its results count only as regression checks, never as acceptance-criteria evidence for this ticket.
- tests/landing-page.test.js cites AC1, AC2, AC3, AC4, AC5, AC6 in its test names, but it was not created or modified by this execution: those identifiers belong to an earlier test file, so its results count only as regression checks, never as acceptance-criteria evidence for this ticket.
- tests/leads.test.js cites AC1, AC2, AC3, AC4, AC5, AC6, AC7, AC8 in its test names, but it was not created or modified by this execution: those identifiers belong to an earlier test file, so its results count only as regression checks, never as acceptance-criteria evidence for this ticket.

## Acceptance criteria

| ID | Status | Description | Evidence / reason |
| --- | --- | --- | --- |
| AC1 | passed | Empty storage is distinguished from corrupted or unreadable existing storage. | Test "\[evidence T-20261205-351a37cab453 AC1\] genuinely empty storage is told apart from corrupted or unreadable storage" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC1. |
| AC2 | passed | Missing storage data is treated as an empty list. | Test "\[evidence T-20261205-351a37cab453 AC2\] missing storage data is read as an empty list" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC2. |
| AC3 | passed | Stored data is treated as invalid for write operations when reading storage fails, JSON parsing fails, the stored value is not an array, or an existing lead record is malformed. | Test "\[evidence T-20261205-351a37cab453 AC3\] read failure, bad JSON, non-array value and malformed record all make storage invalid for writes" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC3. |
| AC4 | passed | Malformed records are not silently discarded during write operations. | Test "\[evidence T-20261205-351a37cab453 AC4,AC18\] malformed lead records survive attempted writes untouched" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC4, AC18. |
| AC5 | passed | The original stored value is preserved whenever storage is invalid. | Test "\[evidence T-20261205-351a37cab453 AC5\] the original stored value is kept whenever storage is invalid" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC5. |
| AC6 | passed | submitEnquiry does not overwrite existing corrupted or unreadable data. | Test "\[evidence T-20261205-351a37cab453 AC6\] submitEnquiry leaves corrupted or unreadable existing data in place" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC6. |
| AC7 | passed | updateLeadStatus refuses to modify invalid stored data. | Test "\[evidence T-20261205-351a37cab453 AC7,AC20\] updateLeadStatus refuses to change invalid stored data" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC7, AC20. |
| AC8 | passed | A clear failure result is returned when storage cannot safely be read or updated. | Test "\[evidence T-20261205-351a37cab453 AC8\] a clear failure result comes back when storage cannot safely be read or updated" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC8. |
| AC9 | passed | Normal first-time submissions succeed when storage is genuinely empty. | Test "\[evidence T-20261205-351a37cab453 AC9,AC14\] a first-time submission into genuinely empty storage succeeds" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC9, AC14. |
| AC10 | passed | All valid existing leads are preserved when adding or updating a lead. | Test "\[evidence T-20261205-351a37cab453 AC10,AC15\] a new submission keeps every valid existing lead" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC10, AC15.; Test "\[evidence T-20261205-351a37cab453 AC10\] a successful status update keeps the other leads unchanged" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC10. |
| AC11 | passed | The enquiry page shows a clear, understandable error when an enquiry cannot be saved because existing storage is unreadable or corrupted. | Test "\[evidence T-20261205-351a37cab453 AC11,AC13\] enquiry page shows a clear plain-language error when existing storage is unreadable" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC11, AC13.; Test "\[evidence T-20261205-351a37cab453 AC11,AC13\] enquiry page shows a clear plain-language error when existing storage is corrupted" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC11, AC13. |
| AC12 | passed | The dashboard shows failure feedback when a status update cannot be saved, and resets the status selector. | Test "\[evidence T-20261205-351a37cab453 AC12,AC13\] dashboard shows failure feedback and resets the selector when saving a status fails" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC12, AC13. |
| AC13 | passed | Messages shown to users do not expose technical errors or stack traces. | Test "\[evidence T-20261205-351a37cab453 AC11,AC13\] enquiry page shows a clear plain-language error when existing storage is unreadable" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC11, AC13.; Test "\[evidence T-20261205-351a37cab453 AC11,AC13\] enquiry page shows a clear plain-language error when existing storage is corrupted" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC11, AC13.; Test "\[evidence T-20261205-351a37cab453 AC12,AC13\] dashboard shows failure feedback and resets the selector when saving a status fails" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC12, AC13.; Test "\[evidence T-20261205-351a37cab453 AC13\] dashboard feedback for an update refused on corrupted storage has no technical details" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC13. |
| AC14 | passed | A first-time submission succeeds. | Test "\[evidence T-20261205-351a37cab453 AC9,AC14\] a first-time submission into genuinely empty storage succeeds" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC9, AC14. |
| AC15 | passed | A submission succeeds while preserving valid existing leads. | Test "\[evidence T-20261205-351a37cab453 AC10,AC15\] a new submission keeps every valid existing lead" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC10, AC15. |
| AC16 | passed | Corrupted JSON in storage is not overwritten. | Test "\[evidence T-20261205-351a37cab453 AC16\] corrupted JSON in storage is never overwritten" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC16. |
| AC17 | passed | A non-array stored value is not overwritten. | Test "\[evidence T-20261205-351a37cab453 AC17\] a non-array stored value is never overwritten" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC17. |
| AC18 | passed | Malformed lead records are not silently discarded during writes. | Test "\[evidence T-20261205-351a37cab453 AC4,AC18\] malformed lead records survive attempted writes untouched" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC4, AC18. |
| AC19 | passed | Storage read failures do not overwrite data. | Test "\[evidence T-20261205-351a37cab453 AC19\] storage read failures leave the saved data intact" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC19. |
| AC20 | passed | Status updates refuse invalid storage. | Test "\[evidence T-20261205-351a37cab453 AC7,AC20\] updateLeadStatus refuses to change invalid stored data" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC7, AC20. |
| AC21 | passed | Storage write failures are reported. | Test "\[evidence T-20261205-351a37cab453 AC21\] storage write failures are reported to the caller" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC21. |
| AC22 | passed | Existing CRM functionality keeps working: submission, listing, status updates, search and filtering. | Test "\[evidence T-20261205-351a37cab453 AC22\] submission, listing, status updates, search and filtering keep working end to end" in tests/leads-evidence-final.test.js passed when run (exit code 0); it declares evidence for AC22. |

## Files changed

- created `tests/leads-evidence-final.test.js`

## Outstanding issues

None.

## Limitations

- Acceptance criteria count as passed only through executed test cases that declare them; a test that declares a criterion but checks the wrong thing still counts.
- The execution provider's summary and step claims are reported as claims, never as evidence.
- The safety assessment is keyword-based; it is a gate in front of the technical restrictions, not proof that the ticket is safe.
- Cost and token figures are as reported by the Claude Code CLI for the execution call (approximate, not verified). Planning cost is not recorded.
- Durations are the recorded execution and validation times only; time between stages is not included.

## Duration and cost

- Execution duration: 2 min 15 s
- Validation duration: 207 ms
- Recorded total: 2 min 15 s
- Execution cost: $0.8853 (reported by the Claude Code CLI; approximate, not verified)
- Execution tokens: input 12, output 18,233, cache read 221,434, cache creation 59,543
- Execution turns: 11
- Planning cost: not recorded
- Validation cost: not applicable (runs locally, no model calls)

_The execution provider's claims are not used as evidence. Generated by the Agentic Software Factory reporting engine._
