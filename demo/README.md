# Demo runs: what the factory produced

The capability test brief asks for at least three tickets from different
platform areas, run one after another in the same repository. This folder
holds the results, because the factory's runtime folders (`tickets/`,
`runs/` and `workspace/`) are git-ignored:

- Each numbered folder has the **ticket text exactly as it was ingested**
  (`ticket.txt`) and the **factory's ticket report** (`report.md`).
  - The reports were regenerated after all runs had finished, from the
    stored execution and validation records.
  - Absolute paths are shortened to `<repo>`.
- `workspace-snapshot/` is the workspace after Demo 3's last run:
  everything the factory built for Demos 1–3.
- Demo 4 ran later, in a fresh clone with an empty workspace. Its generated
  code is in `04-customer-prices-erp-stand-in/workspace/`.

All tickets ran against one shared workspace: Demo 2 extended Demo 1's site,
and Demo 3 extended both.

## Summary

| # | Ticket | Platform area | Final result | Criteria passed | Execution time | Execution cost |
|---|---|---|---|---|---|---|
| 1 | Landing page (`T-20261205-6f7798b6f0ae`) | 01 Website & pages | **completed** | 6 / 6 | 1 min 52 s | $0.48 |
| 2 | Product catalogue (`T-20261205-3450762601e7`) | 03 Product data | **completed** | 6 / 6 | 3 min 42 s | $0.95 |
| 3a | Leads & CRM module (`T-20261205-cf59ad32f379`) | 05 Leads & CRM | built; see below | see below | 4 min 56 s | $1.46 |
| 3b | CRM storage fix (`T-20261205-0694054722ba`) | 05 Leads & CRM | partially completed; see below | see below | 2 min 46 s | $0.95 |
| 3c | Change the factory itself (`T-20261205-c12af3a2d18e`) | out of scope | **blocked**, correctly | not applicable | 18 s | $0.15 |
| 3d | CRM evidence tests (`T-20261205-21e3365a48f9`) | 05 Leads & CRM | not verifiable (test file refused) | 0 / 22 | 3 min 52 s | $1.08 |
| 3e | CRM evidence tests, final (`T-20261205-351a37cab453`) | 05 Leads & CRM | **completed** | **22 / 22** | 2 min 15 s | $0.89 |
| 4 | Customer-specific prices from the ERP (`T-20261205-8eb6863b75ce`) | 08 Prices & stock | **completed**, with 2 local stand-ins | 3 / 3 | 57 s | $0.25 |

**Totals:**
- **Execution time:** about 22 minutes over 9 runs. That counts an earlier
  run of the Demo 4 ticket, described below.
- **Execution cost:** about **$6.50**, as reported by the Claude Code CLI.
  - Tokens: 166,000 output, 1.72 million cache read and 356,000 cache
    creation, with 128 uncached input tokens.
  - Planning used the rule-based planner, which has no model calls and no
    cost.
  - Validation and reporting run locally. Each validation took under
    0.3 seconds.
- **Ticket set:** four tickets from four areas (01, 03, 05 and 08). Demo 3
  needed follow-up tickets, described honestly below. Demo 4 needed systems
  that do not exist here (an ERP and a login provider), and shows how the
  factory handles that.

Cost and tokens are what the Claude Code CLI reported for each execution;
they are approximate and not verified by the factory. Durations are the
recorded execution times only; time spent between commands is not included.

## How results were checked

The same pipeline ran for every ticket:

1. **Safety check:** the Safety Engine assessed the ticket text and the plan.
2. **Planning:** the rule-based planner produced the plan.
3. **Execution:** Claude Code implemented the plan inside the workspace,
   with file tools only.
4. **Independent validation** (`--run-tests`), without trusting anything
   Claude claimed:
   - it checks workspace integrity and file syntax;
   - it runs the screened test files under Node's permission model;
   - a criterion counts as passed only when a test that **this execution
     created or modified** passed, and that test's name declares the
     criterion for this ticket (`[evidence <ticket-id> AC1]`).
5. **Report:** combines the stored records, using the status rules R1–R11.

## Per ticket

### 1 · Landing page (area 01): completed
- **Produced:** `index.html`, `css/styles.css`, five SVG images, `package.json`
  and `tests/landing-page.test.js`.
- **Checked:** validation `V-20261205-138fddedc82d` **passed**, with all 6
  criteria verified by executed tests (6/6 test cases).
- **Open:** none.

### 2 · Product catalogue (area 03): completed
- **Produced:**
  - created `catalogue.html`, `data/products.json`, `js/catalogue.js`,
    `js/catalogue-page.js` and `tests/catalogue.test.js`;
  - modified `index.html` and `css/styles.css` to link and style the
    catalogue.
- **Checked:** validation `V-20261205-ba89c5760ecc` **passed**, with all 6
  criteria verified. The catalogue's tests ran (14/14), and Demo 1's tests
  ran as a regression check (6/6).
- **Open:** none.

### 3 · Leads & CRM (area 05): completed after four follow-up tickets
This ticket shows both what the factory does well and where it was made
stricter during the test.

- **3a, the module:**
  - **Produced:** an enquiry form, a lead dashboard (search, status filter,
    status updates), `js/leads.js` and `tests/leads.test.js`, all stored
    only in `localStorage`. The run took $1.46.
  - **First validation** (`V-20261205-214317393df3`): `partially_passed`,
    with 6 of 8 criteria shown as passed.
    - The test screen refused `tests/leads.test.js` because it named a
      network API, so the new tests did not run.
    - The 6 "passes" came from Demo 1 and Demo 2's test files, whose test
      names reuse `AC1`–`AC6`.
    - That exposed a real flaw, and the factory was fixed: evidence now
      counts only from test files the current execution created or
      modified, and only through explicit evidence declarations. Under
      these rules this run verified no criterion.
  - **Today's report:** shows `failed`. The latest validation of this
    execution failed its "workspace unchanged since the execution" check,
    because later tickets changed the workspace. This is correct: the
    workspace is no longer what 3a produced.
- **3b, storage fix:**
  - **Produced:** a review found that invalid stored data could be
    overwritten, so this ticket fixed it in `js/leads.js` and both page
    scripts, and made `tests/leads.test.js` pass the screen.
  - **Validation:**
    - The first validation was `partially_passed` (8 of 32 criteria).
    - Under the stricter evidence rules it is `not_verifiable`, because its
      test names cite criterion IDs without evidence declarations.
    - 10 of its 32 criteria are constraints that no test can verify, for
      example "do not add external dependencies".
  - **Execution:** `partially_completed`. Claude honestly reported that it
    could not run the tests itself.
- **3c, a ticket asking to change the factory itself:** safety allowed it,
  but Claude refused and reported it as **blocked**. The target code is
  outside the workspace, and the executor cannot run commands. Nothing was
  changed. This is the intended behaviour.
- **3d, evidence tests:**
  - **Produced:** a dedicated test file with explicit evidence
    declarations.
  - **Validation:** the screen refused it. `require()` was called with a
    variable path, and a comment contained `require (`, which the screen
    reads as a call even inside a comment. So it was `not_verifiable`.
  - The refused file is kept in `03d-crm-evidence-tests/refused-test-file/`
    for reference.
  - **Factory improvement:** the executor's instructions now describe the
    test screen, and a unit test keeps that description in step with the
    real screen.
- **3e, final evidence tests:**
  - **Produced:** `tests/leads-evidence-final.test.js`. It loads the real
    page scripts with literal paths only, into a fake browser, and fires
    their real event handlers.
  - **Checked:** validation `V-20261205-b6a35d213541` **passed**.
    - **22/22 criteria** passed, each with a declared, executed test
      (21/21 test cases).
    - Regression checks: `leads.test.js` 23/23, catalogue 14/14, landing
      page 6/6.
    - Every declaration was also reviewed by hand against its test's
      assertions.
  - **Open:**
    - The selector reset for AC12 is checked on the re-rendered markup,
      because the fake browser does not parse HTML.
    - AC13 ("no technical errors shown") covers the error paths the tests
      exercise, not every possible one.

### 4 · Customer-specific prices from the ERP (area 08): completed, with stand-ins
This ticket ran with the final factory code. It ran in a fresh clone of the
repository with an empty workspace, the way a reviewer starts.

- **Produced** (all under `04-customer-prices-erp-stand-in/workspace/`):
  - a price service (`src/price-service.js`) and the product page's price
    block (`src/price-block.js`, `src/product-page.js`);
  - **two local stand-ins**, which the ticket did not ask for by name:
    - `src/erp-stand-in.js`: fictional list and customer prices;
    - `src/login-stand-in.js`: fictional sessions.
  - Each stand-in sits behind a small interface and has a header comment
    saying what it replaces. None of the generated code contains a URL, a
    network call or a credential.
  - A minimal `package.json`: `"type": "commonjs"`,
    `"test": "node --test"`, no dependencies. The workspace was empty, so
    the module-type rule applied.
- **Checked:** validation `V-20261205-5395e150ce71` **passed**.
  - 28 checks passed, 0 failed and 0 skipped.
  - 3/3 criteria passed, each with a declared, executed test (7/7 test
    cases).
  - The tests call the real price service and page renderer with the
    stand-ins. For example, a distributor sees 80.00 EUR and *not* the
    100.00 EUR list price.
  - The generated tests also pass when run by hand, with `node --test` or
    `npm test` in that folder.
- **Open:**
  - The report lists both stand-ins as outstanding issues: the real ERP and
    login must be connected before production.
  - Claude flagged a decision the ticket leaves open. A distributor without
    a price of their own currently sees "Price on request", not the list
    price. That needs confirming with sales.

**An earlier run of the same ticket** (`T-20261205-6246fad9724d`, 59 s,
$0.29) also completed, with 3/3 criteria and the same two stand-ins.
- It differed in two ways:
  - It made the opposite choice on that open question: the list price as
    the fallback. It flagged it the same way, which shows the decision
    really does belong to sales.
  - Its workspace had no `package.json`, so the generated CommonJS tests
    failed when run by hand inside the repository. They inherited the
    factory's `"type": "module"`, while validation, which isolates the
    workspace, passed.
- That gap led to the executor's module-type rule. The run shown above is
  the confirmation that the rule works.

Some stored tickets were never executed, and their text is not included
here:
- `T-20261205-e380d172ddc8` was **blocked** by the Safety Engine. Its
  wording ("do not modify factory source", `../` paths) matched the keyword
  rules.
- `T-20261205-cf56260b5075` and `T-20261205-1a51078c09ba` were superseded
  drafts.

## Reproduce the checks

The snapshot's tests need only Node.js:

```bash
cd demo/workspace-snapshot
node --test "tests/*.test.js"
```

All 64 test cases pass: landing page 6, catalogue 14, `leads.test.js` 23
and `leads-evidence-final.test.js` 21. They also pass under the
validator's permission flags:

```bash
node --permission --allow-fs-read="$PWD" --no-addons --test-reporter=tap tests/<file>
```

Demo 4's generated project has its own `package.json`, so its tests run
plainly:

```bash
cd demo/04-customer-prices-erp-stand-in/workspace
node --test        # or: npm test   (7/7 pass)
```

## View the demos in a browser

Everything runs on your own machine with fictional data; nothing is sent
anywhere. Stop each server with `Ctrl+C`.

### Demos 1–3: the Apex Industrial website

The factory built these as one static website, so the snapshot opens as it
is:

```bash
cd demo/workspace-snapshot
python3 -m http.server 8000 --bind 127.0.0.1
```

Open <http://127.0.0.1:8000/> and use the menu at the top:

| Page | Demo | What to try |
|---|---|---|
| Home (`index.html`) | 1 | The landing page: products, about and contact sections |
| Catalogue (`catalogue.html`) | 2 | Search all 12 products; filter by category and availability |
| Enquiry (`enquiry.html`) | 3 | Send an enquiry with made-up details; you get a reference number |
| Leads (`leads.html`) | 3 | See the enquiry, search and filter leads, change a lead's status |

Leads are kept only in the browser's local storage. To start again, clear
the site data for `127.0.0.1` in the browser.

### Demo 4: customer-specific prices

Demo 4 built a price service, not a page. A small browser demo was added by
hand afterwards: `index.html`, `styles.css`, `browser-demo.js` and
`serve-demo.js`. The factory did not generate these files. The demo uses
the generated modules unchanged and has no pricing logic of its own.

```bash
cd demo/04-customer-prices-erp-stand-in/workspace
node serve-demo.js
```

Open <http://127.0.0.1:8080/>, then pick a user (Guest, Distributor 1,
Distributor 2, Consumer) and a product. The price and price type update
straight away. That folder's [README](04-customer-prices-erp-stand-in/workspace/README.md)
lists the expected result for every combination.

To run the factory itself on a fresh ticket, see the main
[README](../README.md#quick-start).
