// Acceptance tests for the Apex Industrial Leads & CRM module.
// Uses only Node.js built-ins (node:test, node:assert, node:fs) — no third-party packages.
// Run with: node --test tests/
// All names, emails and companies below are fictional example data.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Leads = require("../js/leads.js");
const Catalogue = require("../js/catalogue.js");

const ROOT = path.resolve(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

const enquiryHtml = read("enquiry.html");
const leadsHtml = read("leads.html");
const indexHtml = read("index.html");
const catalogueHtml = read("catalogue.html");
const css = read("css", "styles.css");
const coreScript = read("js", "leads.js");
const enquiryScript = read("js", "enquiry-page.js");
const dashboardScript = read("js", "leads-dashboard.js");

/** In-memory stand-in for window.localStorage. */
function createMemoryStorage(initial) {
  const data = new Map(Object.entries(initial || {}));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => {
      data.set(key, String(value));
    },
    removeItem: (key) => {
      data.delete(key);
    },
    clear: () => data.clear(),
    get length() {
      return data.size;
    },
  };
}

/** Simulates a page refresh: a fresh Storage object holding only the persisted strings. */
function refresh(storage) {
  return createMemoryStorage({ [Leads.STORAGE_KEY]: storage.getItem(Leads.STORAGE_KEY) });
}

function validEnquiry(overrides) {
  return Object.assign(
    {
      fullName: "Jane Example",
      email: "jane.example@example.com",
      phone: "+1 (555) 010-0001",
      company: "Example Fabrication Ltd",
      enquiryType: "Request a quote",
      message: "Please send a quote for two HP-200 hydraulic presses.",
    },
    overrides
  );
}

/** Seeds a storage with three fictional leads created at distinct times. */
function seededStorage() {
  const storage = createMemoryStorage();
  const entries = [
    [validEnquiry(), "L-1", "2026-01-01T09:00:00.000Z"],
    [
      validEnquiry({
        fullName: "Omar Sample",
        email: "omar.sample@example.org",
        phone: "555 010 0002",
        company: "Sample Metals Inc",
        enquiryType: "Technical support",
        message: "Our CX-500 spindle reports an overheating warning.",
      }),
      "L-2",
      "2026-01-02T09:00:00.000Z",
    ],
    [
      validEnquiry({
        fullName: "Lee Tester",
        email: "lee@test-works.example",
        phone: "555-010-0003",
        company: "Testworks Packaging",
        enquiryType: "Product information",
        message: "Can the MC-80 conveyor handle 60 kg crates?",
      }),
      "L-3",
      "2026-01-03T09:00:00.000Z",
    ],
  ];
  for (const [values, id, iso] of entries) {
    const result = Leads.submitEnquiry(storage, values, { id, now: new Date(iso) });
    assert.equal(result.ok, true, `seed ${id} stored`);
  }
  return storage;
}

const ids = (list) => list.map((lead) => lead.id).sort();

test("AC1: Customers can submit enquiries with all required information", () => {
  const storage = createMemoryStorage();
  const result = Leads.submitEnquiry(storage, validEnquiry(), {
    id: "L-100",
    now: new Date("2026-02-01T10:30:00.000Z"),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.lead, {
    id: "L-100",
    fullName: "Jane Example",
    email: "jane.example@example.com",
    phone: "+1 (555) 010-0001",
    company: "Example Fabrication Ltd",
    enquiryType: "Request a quote",
    message: "Please send a quote for two HP-200 hydraulic presses.",
    status: "New",
    createdAt: "2026-02-01T10:30:00.000Z",
    updatedAt: "2026-02-01T10:30:00.000Z",
  });

  // Surrounding whitespace is trimmed; generated IDs are unique.
  const padded = Leads.submitEnquiry(storage, validEnquiry({ fullName: "  Jane Example  " }));
  assert.equal(padded.ok, true);
  assert.equal(padded.lead.fullName, "Jane Example");
  assert.notEqual(padded.lead.id, "L-100");
  assert.match(padded.lead.id, /^L-/);

  // The enquiry page offers every required field with a visible label (R2).
  assert.deepEqual(Leads.FIELD_NAMES, ["fullName", "email", "phone", "company", "enquiryType", "message"]);
  for (const field of Leads.FIELDS) {
    assert.ok(enquiryHtml.includes(`<label for="${field.name}">${field.label}</label>`), `${field.name} label`);
    const control = enquiryHtml.match(new RegExp(`<(input|select|textarea)\\b[^>]*\\bid="${field.name}"[^>]*>`));
    assert.ok(control, `${field.name} control exists`);
    assert.match(control[0], new RegExp(`name="${field.name}"`), `${field.name} has a name`);
    assert.match(control[0], /\srequired\b/, `${field.name} is marked required`);
  }
  assert.match(enquiryHtml, /<input id="email" name="email" type="email"/);
  assert.match(enquiryHtml, /<input id="phone" name="phone" type="tel"/);
  assert.match(enquiryHtml, /<form id="enquiry-form"[^>]*novalidate/);
  assert.match(enquiryHtml, /<button class="btn btn-primary" type="submit">/);

  // Enquiry types offered by the page script come from the core module.
  assert.ok(Leads.ENQUIRY_TYPES.length > 0);
  assert.match(enquiryScript, /Leads\.ENQUIRY_TYPES\.forEach/);
  assert.match(enquiryScript, /Leads\.submitEnquiry\(getStorage\(\), readValues\(\)\)/);

  // The page matches the existing site design: same stylesheet, header, nav, hero, footer (R1).
  for (const html of [enquiryHtml, leadsHtml]) {
    assert.match(html, /^<!DOCTYPE html>/i);
    assert.match(html, /<link rel="stylesheet" href="css\/styles\.css">/);
    assert.match(html, /<header class="site-header">/);
    assert.match(html, /<img class="brand-logo" src="assets\/images\/logo\.svg"/);
    assert.match(html, /<nav class="site-nav" aria-label="Main navigation">/);
    assert.match(html, /<section\b[^>]*class="hero /);
    assert.match(html, /<footer class="site-footer">/);
    assert.match(html, /<a class="skip-link" href="#main">/);
  }
  assert.match(enquiryHtml, /<script src="js\/leads\.js"><\/script>\s*<script src="js\/enquiry-page\.js"><\/script>/);

  // No external services are used: no external URLs, and the page scripts
  // only touch an explicit allow-list of browser globals (browser-local
  // storage, the shared module and event listeners).
  for (const [name, source] of [
    ["enquiry.html", enquiryHtml],
    ["leads.html", leadsHtml],
    ["js/leads.js", coreScript],
    ["js/enquiry-page.js", enquiryScript],
    ["js/leads-dashboard.js", dashboardScript],
  ]) {
    assert.doesNotMatch(source, /https?:\/\//, `${name} references no external URL`);
  }
  const allowedWindowMembers = ["ApexLeads", "localStorage", "addEventListener"];
  for (const [name, source] of [
    ["js/leads.js", coreScript],
    ["js/enquiry-page.js", enquiryScript],
    ["js/leads-dashboard.js", dashboardScript],
  ]) {
    const used = [...source.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
    for (const member of used) {
      assert.ok(allowedWindowMembers.includes(member), `${name} only uses allowed browser globals (found ${member})`);
    }
  }
  for (const html of [enquiryHtml, leadsHtml]) {
    const sources = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(sources.length > 0);
    assert.ok(sources.every((src) => /^js\/[\w-]+\.js$/.test(src)), "only local scripts are loaded");
  }
});

test("AC2: Invalid or incomplete form submissions are rejected with clear error messages", async (t) => {
  await t.test("AC2: each missing required field is rejected with a message", () => {
    for (const name of Leads.REQUIRED_FIELDS) {
      for (const empty of ["", "   ", undefined, null]) {
        const storage = createMemoryStorage();
        const result = Leads.submitEnquiry(storage, validEnquiry({ [name]: empty }));
        assert.equal(result.ok, false, `${name}=${JSON.stringify(empty)} is rejected`);
        assert.deepEqual(Object.keys(result.errors), [name], `only ${name} is reported`);
        assert.ok(result.errors[name].length > 10, `${name} has a readable message`);
        assert.equal(storage.getItem(Leads.STORAGE_KEY), null, "nothing is stored");
      }
    }
    assert.equal(Leads.validateEnquiry({}).errors.fullName, "Please enter your full name.");
    assert.equal(Leads.validateEnquiry({}).errors.enquiryType, "Please select an enquiry type.");
    const all = Leads.validateEnquiry({});
    assert.equal(all.valid, false);
    assert.deepEqual(Object.keys(all.errors).sort(), [...Leads.REQUIRED_FIELDS].sort());
  });

  await t.test("AC2: invalid email addresses are rejected", () => {
    for (const email of ["jane", "jane@", "@example.com", "jane@example", "jane example@example.com", "jane@@example.com", "jane@.com", "jane@example.c"]) {
      const result = Leads.validateEnquiry(validEnquiry({ email }));
      assert.equal(result.valid, false, `${email} is invalid`);
      assert.match(result.errors.email, /valid email address/);
      assert.equal(Leads.isValidEmail(email), false);
    }
    for (const email of ["jane@example.com", "j.example+crm@sub.example.co.uk", "OMAR@EXAMPLE.ORG"]) {
      assert.equal(Leads.isValidEmail(email), true, `${email} is valid`);
    }
  });

  await t.test("AC2: invalid phone numbers are rejected", () => {
    for (const phone of ["12345", "abc-defg-hij", "555 010 00x1", "1234567890123456", "++1 555 010 0000", "555+0100000"]) {
      const result = Leads.validateEnquiry(validEnquiry({ phone }));
      assert.equal(result.valid, false, `${phone} is invalid`);
      assert.match(result.errors.phone, /valid phone number/);
      assert.equal(Leads.isValidPhone(phone), false);
    }
    for (const phone of ["+1 (555) 010-0001", "5550100002", "555.010.0003", "+44 20 7946 0000", "0123456"]) {
      assert.equal(Leads.isValidPhone(phone), true, `${phone} is valid`);
    }
  });

  await t.test("AC2: unknown enquiry types and too-short messages are rejected", () => {
    const badType = Leads.validateEnquiry(validEnquiry({ enquiryType: "Free stuff" }));
    assert.equal(badType.valid, false);
    assert.match(badType.errors.enquiryType, /enquiry types/);
    const shortMessage = Leads.validateEnquiry(validEnquiry({ message: "Hi" }));
    assert.equal(shortMessage.valid, false);
    assert.match(shortMessage.errors.message, /at least 10 characters/);
    const longName = Leads.validateEnquiry(validEnquiry({ fullName: "x".repeat(101) }));
    assert.equal(longName.valid, false);
    assert.match(longName.errors.fullName, /100 characters or fewer/);
  });

  await t.test("AC2: the page shows field messages, an error summary and success feedback", () => {
    for (const name of Leads.FIELD_NAMES) {
      assert.match(enquiryHtml, new RegExp(`id="${name}"[^>]*aria-describedby="[^"]*${name}-error`), `${name} described by its error`);
      assert.match(enquiryHtml, new RegExp(`<p id="${name}-error" class="field-error" hidden></p>`), `${name} error container`);
    }
    assert.match(enquiryHtml, /<div id="enquiry-error-summary" class="form-error-summary" role="alert"/);
    assert.match(enquiryHtml, /<div id="enquiry-success" class="form-success" role="status"/);
    assert.match(enquiryScript, /setAttribute\("aria-invalid", "true"\)/);
    assert.match(enquiryScript, /Your enquiry was not sent/);
    assert.match(enquiryScript, /Thank you, /);
    assert.match(css, /\.field-error\s*\{/);
    assert.match(css, /\.form-success\s*\{/);
  });
});

test("AC3: Successfully submitted enquiries are stored in localStorage", () => {
  const storage = createMemoryStorage();
  assert.equal(Leads.STORAGE_KEY, "apexIndustrial.leads");
  Leads.submitEnquiry(storage, validEnquiry(), { id: "L-1" });
  Leads.submitEnquiry(storage, validEnquiry({ fullName: "Omar Sample" }), { id: "L-2" });

  const raw = storage.getItem(Leads.STORAGE_KEY);
  assert.equal(typeof raw, "string", "stored as a JSON string");
  const stored = JSON.parse(raw);
  assert.deepEqual(stored.map((l) => l.id), ["L-1", "L-2"]);
  assert.equal(stored[1].fullName, "Omar Sample");
  assert.equal(stored[0].message, validEnquiry().message);

  // Data persists after a refresh.
  const reloaded = Leads.loadLeads(refresh(storage));
  assert.deepEqual(reloaded, stored);

  // Invalid submissions do not change stored data.
  Leads.submitEnquiry(storage, validEnquiry({ email: "not-an-email" }));
  assert.equal(Leads.loadLeads(storage).length, 2);

  // Missing, corrupt or unexpected data never breaks the page.
  assert.deepEqual(Leads.loadLeads(createMemoryStorage()), []);
  assert.deepEqual(Leads.loadLeads(createMemoryStorage({ [Leads.STORAGE_KEY]: "{not json" })), []);
  assert.deepEqual(Leads.loadLeads(createMemoryStorage({ [Leads.STORAGE_KEY]: '{"a":1}' })), []);
  assert.deepEqual(Leads.loadLeads(null), []);
  const mixed = Leads.loadLeads(
    createMemoryStorage({ [Leads.STORAGE_KEY]: JSON.stringify([null, { id: "L-9", status: "Bogus" }, 5]) })
  );
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].status, "New", "unknown status falls back to New");

  // A storage failure (e.g. quota exceeded) is reported, not hidden.
  const failing = createMemoryStorage();
  failing.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  const failed = Leads.submitEnquiry(failing, validEnquiry());
  assert.equal(failed.ok, false);
  assert.equal(failed.storageError, true);

  // The browser page uses window.localStorage.
  assert.match(enquiryScript, /window\.localStorage/);
  assert.match(dashboardScript, /window\.localStorage/);
});

test("AC4: Submitted enquiries appear in the leads dashboard", () => {
  const storage = seededStorage();
  const leads = Leads.loadLeads(refresh(storage));
  assert.equal(leads.length, 3);

  // With no search or filter every lead is listed, newest first.
  const listed = Leads.queryLeads(leads, {});
  assert.deepEqual(listed.map((l) => l.id), ["L-3", "L-2", "L-1"]);

  const esc = Leads.escapeHtml;
  for (const lead of leads) {
    const card = Leads.renderLeadCard(lead);
    assert.match(card, new RegExp(`^<li class="lead-card" data-lead-id="${lead.id}">`));
    assert.ok(card.includes(`<h3 class="lead-name">${esc(lead.fullName)}</h3>`), `${lead.id} name`);
    assert.ok(card.includes(`>${esc(lead.email)}</a></dd>`), `${lead.id} email`);
    assert.ok(card.includes(`<dd class="lead-company">${esc(lead.company)}</dd>`), `${lead.id} company`);
    assert.ok(card.includes(`<dd class="lead-type">${esc(lead.enquiryType)}</dd>`), `${lead.id} type`);
    assert.ok(card.includes(`>${esc(lead.phone)}</a></dd>`), `${lead.id} phone`);
    // Enquiry details include the original message (R11).
    assert.match(card, /<details class="lead-details">[\s\S]*<summary>View enquiry details/);
    assert.ok(card.includes(`<p class="lead-message">${esc(lead.message)}</p>`), `${lead.id} original message`);
    assert.ok(card.includes(`<dd class="lead-detail-status">${esc(lead.status)}</dd>`), `${lead.id} status`);
  }

  // User-supplied text is HTML-escaped.
  const tricky = Leads.createLead(validEnquiry({ fullName: "<img src=x onerror=alert(1)>", message: "Hi <b>there</b> & bye" }), { id: "L-X" });
  const html = Leads.renderLeadCard(tricky);
  assert.doesNotMatch(html, /<img src=x/);
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("Hi &lt;b&gt;there&lt;/b&gt; &amp; bye"));

  // Summary counts per status.
  assert.deepEqual(Leads.countByStatus(leads), { New: 3, Contacted: 0, Qualified: 0, Closed: 0 });

  // Dashboard page structure.
  assert.match(leadsHtml, /<ul id="leads-list" class="leads-list"><\/ul>/);
  assert.match(leadsHtml, /<script src="js\/leads\.js"><\/script>\s*<script src="js\/leads-dashboard\.js"><\/script>/);
  assert.match(dashboardScript, /Leads\.loadLeads\(getStorage\(\)\)/);
  assert.match(dashboardScript, /Leads\.renderLeadCard/);
  assert.match(leadsHtml, /No enquiries have been submitted yet/);
});

test("AC5: Lead statuses can be updated and remain updated after refreshing the page", () => {
  assert.deepEqual(Leads.LEAD_STATUSES, ["New", "Contacted", "Qualified", "Closed"]);

  let storage = seededStorage();
  for (const status of ["Contacted", "Qualified", "Closed", "New", "Qualified"]) {
    const result = Leads.updateLeadStatus(storage, "L-2", status, { now: new Date("2026-03-01T12:00:00.000Z") });
    assert.equal(result.ok, true, `update to ${status}`);
    assert.equal(result.lead.status, status);
    storage = refresh(storage);
    const reloaded = Leads.findLeadById(Leads.loadLeads(storage), "L-2");
    assert.equal(reloaded.status, status, `${status} persists after refresh`);
    assert.equal(reloaded.updatedAt, "2026-03-01T12:00:00.000Z");
  }
  // Other leads are untouched.
  const others = Leads.loadLeads(storage).filter((l) => l.id !== "L-2");
  assert.ok(others.every((l) => l.status === "New"));

  // Invalid statuses and unknown leads are rejected without changing data.
  const before = storage.getItem(Leads.STORAGE_KEY);
  for (const status of ["Won", "new", "", null]) {
    const result = Leads.updateLeadStatus(storage, "L-2", status);
    assert.equal(result.ok, false, `status ${String(status)} rejected`);
    assert.match(result.error, /allowed values are: New, Contacted, Qualified, Closed/);
  }
  const missing = Leads.updateLeadStatus(storage, "L-404", "Closed");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not found/);
  assert.equal(storage.getItem(Leads.STORAGE_KEY), before);

  // The dashboard card offers a labelled status selector with the current status selected.
  const card = Leads.renderLeadCard(Leads.findLeadById(Leads.loadLeads(storage), "L-2"));
  assert.match(card, /<label for="status-L-2">Lead status/);
  assert.match(card, /<select id="status-L-2" class="lead-status-select" data-lead-id="L-2">/);
  const options = [...card.matchAll(/<option value="([^"]+)"( selected)?>/g)];
  assert.deepEqual(options.map((m) => m[1]), Leads.LEAD_STATUSES);
  assert.deepEqual(options.filter((m) => m[2]).map((m) => m[1]), ["Qualified"]);
  assert.match(dashboardScript, /Leads\.updateLeadStatus\(getStorage\(\), id, select\.value\)/);

  // All pages are responsive for desktop, tablet and mobile (R12).
  for (const html of [enquiryHtml, leadsHtml]) {
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  }
  assert.match(css, /\.form-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2, 1fr\)/, "desktop form: 2 columns");
  assert.match(css, /\.leads-list\s*\{[^}]*grid-template-columns:\s*repeat\(2, 1fr\)/, "desktop leads: 2 columns");
  const tabletStart = css.indexOf("@media (max-width: 1024px)");
  const mobileStart = css.indexOf("@media (max-width: 640px)");
  assert.ok(tabletStart > 0 && mobileStart > tabletStart);
  const tablet = css.slice(tabletStart, mobileStart);
  assert.match(tablet, /\.leads-list\s*\{\s*grid-template-columns:\s*1fr;/, "tablet leads: 1 column");
  const mobile = css.slice(mobileStart);
  assert.match(mobile, /\.form-grid,[\s\S]*?\.leads-list\s*\{\s*grid-template-columns:\s*1fr;/, "mobile: single column");
});

test("AC6: Search works using customer name, email and company name", () => {
  const leads = Leads.loadLeads(seededStorage());
  // By name (case-insensitive, multi-word)
  assert.deepEqual(ids(Leads.searchLeads(leads, "omar sample")), ["L-2"]);
  assert.deepEqual(ids(Leads.searchLeads(leads, "JANE")), ["L-1"]);
  // By email (full and partial)
  assert.deepEqual(ids(Leads.searchLeads(leads, "lee@test-works.example")), ["L-3"]);
  assert.deepEqual(ids(Leads.searchLeads(leads, "example.org")), ["L-2"]);
  // By company name
  assert.deepEqual(ids(Leads.searchLeads(leads, "Sample Metals")), ["L-2"]);
  assert.deepEqual(ids(Leads.searchLeads(leads, "packaging")), ["L-3"]);
  assert.deepEqual(ids(Leads.searchLeads(leads, "fabrication")), ["L-1"]);
  // Empty query returns all; unknown returns none.
  assert.equal(Leads.searchLeads(leads, "   ").length, 3);
  assert.equal(Leads.searchLeads(leads, undefined).length, 3);
  assert.equal(Leads.searchLeads(leads, "no-such-lead-xyz").length, 0);
  // Search does not match other fields such as message or phone.
  assert.deepEqual(Leads.searchLeads(leads, "overheating"), []);
  assert.deepEqual(Leads.searchLeads(leads, "010-0003"), []);
  // The dashboard offers a labelled search input wired to the query.
  assert.match(leadsHtml, /<label for="leads-search">Search by name, email or company<\/label>/);
  assert.match(leadsHtml, /<input id="leads-search"[^>]*type="search"/);
  assert.match(dashboardScript, /query: els\.search\.value/);
});

test("AC7: Status filtering displays only matching leads", () => {
  const storage = seededStorage();
  Leads.updateLeadStatus(storage, "L-1", "Contacted");
  Leads.updateLeadStatus(storage, "L-3", "Contacted");
  Leads.updateLeadStatus(storage, "L-2", "Closed");
  const leads = Leads.loadLeads(storage);

  const contacted = Leads.filterLeadsByStatus(leads, "Contacted");
  assert.deepEqual(ids(contacted), ["L-1", "L-3"]);
  assert.ok(contacted.every((l) => l.status === "Contacted"));
  assert.deepEqual(ids(Leads.filterLeadsByStatus(leads, "Closed")), ["L-2"]);
  assert.deepEqual(Leads.filterLeadsByStatus(leads, "Qualified"), []);
  assert.deepEqual(Leads.filterLeadsByStatus(leads, "New"), []);
  assert.equal(Leads.filterLeadsByStatus(leads, "").length, 3);
  assert.equal(Leads.filterLeadsByStatus(leads, "all").length, 3);

  // Search and filter combined.
  assert.deepEqual(ids(Leads.queryLeads(leads, { query: "example", status: "Contacted" })), ["L-1", "L-3"]);
  assert.deepEqual(ids(Leads.queryLeads(leads, { query: "jane", status: "Contacted" })), ["L-1"]);
  assert.deepEqual(Leads.queryLeads(leads, { query: "jane", status: "Closed" }), []);

  // The dashboard offers a labelled status filter with every status.
  assert.match(leadsHtml, /<label for="status-filter">Status<\/label>/);
  assert.match(leadsHtml, /<select id="status-filter" name="status">\s*<option value="">All statuses<\/option>/);
  assert.match(dashboardScript, /Leads\.LEAD_STATUSES\.forEach/);
  assert.match(dashboardScript, /status: els\.statusFilter\.value/);
});

test("AC8: Existing homepage and product catalogue functionality continue working", () => {
  // Homepage keeps its four in-page navigation links and core sections.
  const nav = indexHtml.match(/<nav\b[\s\S]*?<\/nav>/i)[0];
  const labels = [...nav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/gi)].map((m) => m[2].trim());
  assert.deepEqual(labels, ["Home", "Products", "About Us", "Contact"]);
  for (const id of ["home", "products", "about", "contact"]) {
    assert.match(indexHtml, new RegExp(`<section\\b[^>]*id="${id}"`), `homepage section #${id}`);
  }
  const featured = indexHtml.match(/<li class="product-card">/g) || [];
  assert.equal(featured.length, 3, "three featured products remain");
  assert.match(indexHtml, /<a\b[^>]*href="catalogue\.html"/, "homepage still links to the catalogue");
  assert.match(indexHtml, /<a\b[^>]*href="enquiry\.html"/, "homepage links to the enquiry page");

  // Catalogue page keeps its scripts, controls and data.
  assert.match(catalogueHtml, /<script src="js\/catalogue\.js"><\/script>\s*<script src="js\/catalogue-page\.js"><\/script>/);
  for (const id of ["catalogue-search", "category-filter", "availability-filter", "catalogue-grid", "product-detail"]) {
    assert.match(catalogueHtml, new RegExp(`id="${id}"`), `catalogue #${id}`);
  }
  const data = JSON.parse(read("data", "products.json"));
  assert.equal(Catalogue.validateCatalogue(data).valid, true, "product data still valid");
  assert.ok(data.products.length >= 10);
  assert.equal(Catalogue.queryCatalogue(data.products, {}).length, data.products.length);
  assert.deepEqual(Catalogue.searchProducts(data.products, "APX-CNC-0500").map((p) => p.id), ["P-001"]);

  // Existing layout rules are still present.
  assert.match(css, /\.product-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3, 1fr\)/);
  assert.match(css, /\.catalogue-controls\s*\{[^}]*grid-template-columns:\s*2fr 1fr 1fr auto/);

  // The leads module does not leak into the catalogue global or vice versa.
  assert.notEqual(Leads, Catalogue);
  assert.equal(typeof Catalogue.renderProductCard, "function");
  assert.equal(typeof Leads.renderLeadCard, "function");

  // New pages do not reuse IDs within themselves (would break labels/anchors).
  for (const [name, html] of [["enquiry.html", enquiryHtml], ["leads.html", leadsHtml], ["index.html", indexHtml]]) {
    const idList = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(idList).size, idList.length, `${name} has no duplicate ids`);
  }
});

// ---------------------------------------------------------------------------
// Regression tests: stored leads must never be lost or overwritten when the
// existing browser-local data is unreadable, corrupted or malformed.
// ---------------------------------------------------------------------------

/** Wraps a memory storage and counts every write attempt. */
function trackWrites(storage) {
  const originalSet = storage.setItem;
  storage.writes = 0;
  storage.setItem = (key, value) => {
    storage.writes += 1;
    return originalSet(key, value);
  };
  return storage;
}

function storageWith(rawValue) {
  return trackWrites(createMemoryStorage({ [Leads.STORAGE_KEY]: rawValue }));
}

/** Checks that a failure result is clear and free of technical details. */
function assertFriendlyMessage(message) {
  assert.equal(typeof message, "string");
  assert.ok(message.length > 20, "message is descriptive");
  assert.doesNotMatch(message, /\bat\s+\S+\s+\(|Error:|SyntaxError|undefined|\bnull\b|\.js:\d+/, "no technical details");
}

const INVALID_STORED_VALUES = [
  ["corrupted JSON", "{not json"],
  ["truncated JSON array", '[{"id":"L-1"'],
  ["non-array object", '{"id":"L-1","fullName":"Jane Example"}'],
  ["non-array number", "42"],
  ["non-array string", '"leads"'],
  ["JSON null", "null"],
  ["array with a malformed record", JSON.stringify([{ id: "L-1", fullName: "Jane Example", status: "New" }, { fullName: "No Id" }])],
  ["array with a non-object record", JSON.stringify([{ id: "L-1", status: "New" }, 5])],
  ["array with an empty id", JSON.stringify([{ id: "", status: "New" }])],
];

test("Regression: first-time submission into genuinely empty storage succeeds", () => {
  for (const initial of [undefined, { [Leads.STORAGE_KEY]: "" }, { [Leads.STORAGE_KEY]: "[]" }]) {
    const storage = trackWrites(createMemoryStorage(initial));
    const state = Leads.readStoredLeads(storage);
    assert.equal(state.ok, true, "empty storage is safe to write");
    assert.equal(state.empty, true, "empty storage is recognised as empty");
    assert.deepEqual(Leads.loadLeads(storage), [], "missing data is an empty list");

    const result = Leads.submitEnquiry(storage, validEnquiry(), { id: "L-1", now: new Date("2026-04-01T08:00:00.000Z") });
    assert.equal(result.ok, true);
    assert.equal(result.storageError, undefined);
    assert.equal(storage.writes, 1);
    const stored = JSON.parse(storage.getItem(Leads.STORAGE_KEY));
    assert.deepEqual(stored.map((l) => l.id), ["L-1"]);
    assert.equal(stored[0].status, "New");
  }
});

test("Regression: submission preserves all valid existing leads exactly", () => {
  const existing = [
    { id: "L-1", fullName: "Jane Example", email: "jane.example@example.com", phone: "555 010 0001", company: "Example Fabrication Ltd", enquiryType: "Other", message: "First example message.", status: "Qualified", createdAt: "2026-01-01T09:00:00.000Z", updatedAt: "2026-01-05T09:00:00.000Z", note: "extra field kept" },
    { id: "L-2", fullName: "Omar Sample", email: "omar.sample@example.org", phone: "555 010 0002", company: "Sample Metals Inc", enquiryType: "Technical support", message: "Second example message.", status: "Closed", createdAt: "2026-01-02T09:00:00.000Z", updatedAt: "2026-01-06T09:00:00.000Z" },
  ];
  const storage = storageWith(JSON.stringify(existing));
  const result = Leads.submitEnquiry(storage, validEnquiry({ fullName: "Lee Tester" }), { id: "L-3" });
  assert.equal(result.ok, true);
  const stored = JSON.parse(storage.getItem(Leads.STORAGE_KEY));
  assert.equal(stored.length, 3);
  assert.deepEqual(stored.slice(0, 2), existing, "existing leads are written back unchanged");
  assert.equal(stored[2].id, "L-3");
  assert.equal(stored[2].fullName, "Lee Tester");
});

test("Regression: invalid existing storage is never overwritten by submitEnquiry", () => {
  for (const [label, raw] of INVALID_STORED_VALUES) {
    const storage = storageWith(raw);
    const state = Leads.readStoredLeads(storage);
    assert.equal(state.ok, false, `${label} is invalid for writes`);
    assert.equal(state.empty, false, `${label} is not treated as empty`);
    assert.ok(Leads.STORAGE_PROBLEMS.includes(state.problem), `${label} has a known problem code`);

    const result = Leads.submitEnquiry(storage, validEnquiry(), { id: "L-NEW" });
    assert.equal(result.ok, false, `${label}: submission is refused`);
    assert.equal(result.storageError, true, `${label}: storage error reported`);
    assert.equal(result.lead, null);
    assert.deepEqual(result.errors, {});
    assertFriendlyMessage(result.message);
    assert.equal(storage.writes, 0, `${label}: nothing is written`);
    assert.equal(storage.getItem(Leads.STORAGE_KEY), raw, `${label}: original value preserved`);
  }
});

test("Regression: specific invalid cases are classified distinctly", () => {
  assert.equal(Leads.readStoredLeads(storageWith("{not json")).problem, "invalid-json");
  assert.equal(Leads.readStoredLeads(storageWith('{"a":1}')).problem, "not-array");
  assert.equal(Leads.readStoredLeads(storageWith(JSON.stringify([{ id: "L-1" }, null]))).problem, "malformed-record");
  assert.equal(Leads.readStoredLeads(null).problem, "unavailable");
  assert.equal(Leads.inspectLeadStorage(storageWith("{not json")).ok, false);
  assertFriendlyMessage(Leads.inspectLeadStorage(storageWith("{not json")).message);
  assert.equal(Leads.inspectLeadStorage(createMemoryStorage()).ok, true);
  assert.equal(Leads.inspectLeadStorage(createMemoryStorage()).empty, true);
  assert.equal(Leads.inspectLeadStorage(createMemoryStorage()).message, null);
});

test("Regression: malformed lead records are not silently discarded during writes", () => {
  const records = [
    { id: "L-1", fullName: "Jane Example", status: "New" },
    { fullName: "Record without id", status: "New" },
    { id: "L-3", fullName: "Lee Tester", status: "Contacted" },
  ];
  const raw = JSON.stringify(records);

  const storage = storageWith(raw);
  const submitted = Leads.submitEnquiry(storage, validEnquiry(), { id: "L-4" });
  assert.equal(submitted.ok, false);
  assert.equal(submitted.storageProblem, "malformed-record");
  const updated = Leads.updateLeadStatus(storage, "L-1", "Closed");
  assert.equal(updated.ok, false);
  assert.equal(updated.storageProblem, "malformed-record");
  assert.equal(storage.writes, 0);
  assert.equal(storage.getItem(Leads.STORAGE_KEY), raw, "malformed record is still stored");
  assert.deepEqual(JSON.parse(storage.getItem(Leads.STORAGE_KEY)), records);

  // Display still shows the valid leads without changing storage.
  assert.deepEqual(Leads.loadLeads(storage).map((l) => l.id), ["L-1", "L-3"]);
  assert.equal(storage.writes, 0);
});

test("Regression: storage read failures do not overwrite data", () => {
  const raw = JSON.stringify([{ id: "L-1", fullName: "Jane Example", status: "New" }]);
  const storage = storageWith(raw);
  const originalGet = storage.getItem;
  storage.getItem = () => {
    throw new Error("SecurityError: storage read blocked");
  };

  const submitted = Leads.submitEnquiry(storage, validEnquiry(), { id: "L-2" });
  assert.equal(submitted.ok, false);
  assert.equal(submitted.storageError, true);
  assert.equal(submitted.storageProblem, "read-failed");
  assertFriendlyMessage(submitted.message);

  const updated = Leads.updateLeadStatus(storage, "L-1", "Closed");
  assert.equal(updated.ok, false);
  assert.equal(updated.storageError, true);
  assertFriendlyMessage(updated.error);

  assert.deepEqual(Leads.loadLeads(storage), [], "display falls back to an empty list without throwing");
  assert.equal(storage.writes, 0, "nothing is written after a read failure");
  storage.getItem = originalGet;
  assert.equal(storage.getItem(Leads.STORAGE_KEY), raw, "original value preserved");

  // No storage at all is reported, not hidden.
  const none = Leads.submitEnquiry(null, validEnquiry());
  assert.equal(none.ok, false);
  assert.equal(none.storageError, true);
  assert.equal(none.storageProblem, "unavailable");
});

test("Regression: status updates refuse invalid storage", () => {
  for (const [label, raw] of INVALID_STORED_VALUES) {
    const storage = storageWith(raw);
    const result = Leads.updateLeadStatus(storage, "L-1", "Contacted");
    assert.equal(result.ok, false, `${label}: update refused`);
    assert.equal(result.storageError, true, `${label}: storage error reported`);
    assert.equal(result.lead, null);
    assertFriendlyMessage(result.error);
    assert.equal(storage.writes, 0, `${label}: nothing is written`);
    assert.equal(storage.getItem(Leads.STORAGE_KEY), raw, `${label}: original value preserved`);
  }
});

test("Regression: status updates preserve all other valid leads exactly", () => {
  const existing = [
    { id: "L-1", fullName: "Jane Example", status: "New", createdAt: "2026-01-01T09:00:00.000Z", updatedAt: "2026-01-01T09:00:00.000Z", note: "kept" },
    { id: "L-2", fullName: "Omar Sample", status: "Qualified", createdAt: "2026-01-02T09:00:00.000Z", updatedAt: "2026-01-02T09:00:00.000Z" },
  ];
  const storage = storageWith(JSON.stringify(existing));
  const result = Leads.updateLeadStatus(storage, "L-1", "Contacted", { now: new Date("2026-05-01T10:00:00.000Z") });
  assert.equal(result.ok, true);
  assert.equal(result.lead.status, "Contacted");
  const stored = JSON.parse(storage.getItem(Leads.STORAGE_KEY));
  assert.deepEqual(stored[0], Object.assign({}, existing[0], { status: "Contacted", updatedAt: "2026-05-01T10:00:00.000Z" }));
  assert.deepEqual(stored[1], existing[1], "other leads unchanged");
});

test("Regression: storage write failures are reported", () => {
  const raw = JSON.stringify([{ id: "L-1", fullName: "Jane Example", status: "New" }]);
  const storage = createMemoryStorage({ [Leads.STORAGE_KEY]: raw });
  storage.setItem = () => {
    throw new Error("QuotaExceededError");
  };

  const submitted = Leads.submitEnquiry(storage, validEnquiry(), { id: "L-2" });
  assert.equal(submitted.ok, false);
  assert.equal(submitted.storageError, true);
  assert.equal(submitted.storageProblem, "write-failed");
  assertFriendlyMessage(submitted.message);

  const updated = Leads.updateLeadStatus(storage, "L-1", "Closed");
  assert.equal(updated.ok, false);
  assert.equal(updated.storageError, true);
  assert.equal(updated.storageProblem, "write-failed");
  assertFriendlyMessage(updated.error);

  assert.equal(storage.getItem(Leads.STORAGE_KEY), raw, "stored data unchanged");
});

test("Regression: pages show clear storage feedback without technical details", () => {
  // The enquiry page shows the module's plain-language message, HTML-escaped.
  assert.match(enquiryScript, /showStorageError\(result\)/);
  assert.match(enquiryScript, /Leads\.escapeHtml\(detail\)/);
  assert.match(enquiryScript, /Your enquiry could not be saved in this browser/);
  assert.doesNotMatch(enquiryScript, /\.stack\b/);
  // The dashboard reports failed status updates and unreadable stored data.
  assert.match(dashboardScript, /showStatus\(result\.error \|\| "The status change could not be saved\."/);
  assert.match(dashboardScript, /Leads\.inspectLeadStorage\(storage\)/);
  assert.doesNotMatch(dashboardScript, /\.stack\b/);
  // Messages for every problem are readable.
  for (const problem of [...Leads.STORAGE_PROBLEMS, "write-failed"]) {
    assertFriendlyMessage(Leads.storageProblemMessage(problem));
  }
});
