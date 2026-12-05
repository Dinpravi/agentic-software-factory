// Final independent acceptance-evidence tests for the Apex Industrial
// Leads & CRM module (ticket T-20261205-351a37cab453).
//
// Built only on Node.js built-ins (node:test and node:assert); no third-party
// packages. The CRM code under test is always the real module js/leads.js and
// the real page scripts js/enquiry-page.js and js/leads-dashboard.js, which are
// loaded through loadPageScript (literal paths). Only browser APIs (DOM and
// localStorage) are replaced by minimal fakes, all defined in this file.
// No other test file is used. All people, emails and companies are
// fictional example data.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const Leads = require("../js/leads.js");

const STORE_KEY = Leads.STORAGE_KEY;
const CLOCK = new Date("2026-04-01T10:00:00.000Z");

// Texts thrown by the fake storage when it fails. Users must never see them.
const FAKE_READ_FAILURE = "SecurityError: fake read failure at FakeStore.getItem (fake-store.js:7:3)";
const FAKE_WRITE_FAILURE = "QuotaExceededError: fake write failure at FakeStore.setItem (fake-store.js:15:3)";

// Signs of technical error details or stack traces in user-facing text.
const TECHNICAL_TEXT =
  /SyntaxError|TypeError|RangeError|SecurityError|QuotaExceeded|Error:|Unexpected token|JSON\.parse|stack|\bat\s+\S+\s+\(|\.js:\d+|fake-store|fake read|fake write|read-failed|invalid-json|not-array|malformed-record|write-failed|undefined|\[object/i;

// ---------------------------------------------------------------------------
// Fake localStorage
// ---------------------------------------------------------------------------

/**
 * Creates a minimal Storage-like fake. Reads or writes fail while
 * breakReads / breakWrites are true. raw() looks at the saved value directly,
 * so it also works while reads fail.
 */
function makeFakeStore(initial, flags) {
  const settings = flags || {};
  const saved = new Map();
  if (initial !== undefined) {
    saved.set(STORE_KEY, initial);
  }
  const store = {
    breakReads: Boolean(settings.breakReads),
    breakWrites: Boolean(settings.breakWrites),
    writeAttempts: 0,
    getItem(key) {
      if (store.breakReads) {
        throw new Error(FAKE_READ_FAILURE);
      }
      return saved.has(key) ? saved.get(key) : null;
    },
    setItem(key, value) {
      store.writeAttempts += 1;
      if (store.breakWrites) {
        throw new Error(FAKE_WRITE_FAILURE);
      }
      saved.set(key, String(value));
    },
    removeItem(key) {
      saved.delete(key);
    },
    raw() {
      return saved.has(STORE_KEY) ? saved.get(STORE_KEY) : null;
    },
    hasEntry() {
      return saved.has(STORE_KEY);
    },
    overwriteDirectly(value) {
      saved.set(STORE_KEY, value);
    }
  };
  return store;
}

// ---------------------------------------------------------------------------
// Example data
// ---------------------------------------------------------------------------

function validEnquiry(changes) {
  return Object.assign(
    {
      fullName: "Casey Fictional",
      email: "casey.fictional@example.com",
      phone: "+31 20 555 0101",
      company: "Fictional Gears BV",
      enquiryType: "Technical support",
      message: "Our test conveyor needs a maintenance visit next month."
    },
    changes || {}
  );
}

function storedLead(id, changes) {
  return Object.assign(
    {
      id: id,
      fullName: "Drew Imaginary",
      email: "drew@example.net",
      phone: "+1 555 010 2222",
      company: "Imaginary Castings LLC",
      enquiryType: "Request a quote",
      message: "Please quote two hydraulic presses for our demo plant.",
      status: "New",
      createdAt: "2026-03-10T08:00:00.000Z",
      updatedAt: "2026-03-10T08:00:00.000Z"
    },
    changes || {}
  );
}

const EXISTING = [
  storedLead("L-F001"),
  storedLead("L-F002", {
    fullName: "Sam Madeup",
    email: "sam.madeup@example.org",
    company: "Madeup Machining Oy",
    status: "Qualified",
    createdAt: "2026-03-11T08:00:00.000Z",
    updatedAt: "2026-03-11T08:00:00.000Z"
  })
];
const EXISTING_JSON = JSON.stringify(EXISTING);
const BROKEN_JSON = '[{"id":"L-F001","fullName":"Drew Ima';
const NON_ARRAY_JSON = JSON.stringify({ leads: EXISTING });
const MALFORMED_RECORD = { fullName: "No identifier here", status: "Contacted" };
const WITH_MALFORMED_JSON = JSON.stringify([EXISTING[0], MALFORMED_RECORD]);

/** Every kind of invalid stored data, with the problem the module reports. */
function invalidStores() {
  return [
    { label: "unreadable storage", problem: "read-failed", store: makeFakeStore(EXISTING_JSON, { breakReads: true }) },
    { label: "corrupted JSON", problem: "invalid-json", store: makeFakeStore(BROKEN_JSON) },
    { label: "non-array value", problem: "not-array", store: makeFakeStore(NON_ARRAY_JSON) },
    { label: "malformed record", problem: "malformed-record", store: makeFakeStore(WITH_MALFORMED_JSON) }
  ];
}

function checkPlainLanguage(text, where) {
  assert.equal(typeof text, "string", where + ": expected text");
  assert.ok(text.trim().length > 0, where + ": expected a non-empty message");
  assert.ok(!TECHNICAL_TEXT.test(text), where + ": technical details exposed: " + text);
  assert.ok(!text.includes(FAKE_READ_FAILURE), where + ": read failure text exposed");
  assert.ok(!text.includes(FAKE_WRITE_FAILURE), where + ": write failure text exposed");
}

function textOf(html) {
  return String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Fake DOM and window
// ---------------------------------------------------------------------------

function makeElement(id, tag) {
  const attrs = {};
  const handlers = {};
  const classNames = new Set();
  const el = {
    id: id || "",
    tagName: String(tag || "div").toUpperCase(),
    name: "",
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    hasFocus: false,
    children: [],
    classList: {
      add(name) {
        classNames.add(name);
      },
      remove(name) {
        classNames.delete(name);
      },
      contains(name) {
        return classNames.has(name);
      },
      toggle(name, force) {
        const enable = force === undefined ? !classNames.has(name) : Boolean(force);
        if (enable) {
          classNames.add(name);
        } else {
          classNames.delete(name);
        }
        return enable;
      }
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    removeAttribute(name) {
      delete attrs[name];
    },
    appendChild(child) {
      el.children.push(child);
      return child;
    },
    addEventListener(type, handler) {
      (handlers[type] = handlers[type] || []).push(handler);
    },
    fire(type, event) {
      (handlers[type] || []).forEach((handler) => handler(event));
    },
    handlerCount(type) {
      return (handlers[type] || []).length;
    },
    focus() {
      el.hasFocus = true;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    closest() {
      return null;
    }
  };
  return el;
}

function makeDocument() {
  const byId = new Map();
  return {
    readyState: "complete",
    add(el) {
      byId.set(el.id, el);
      return el;
    },
    getElementById(id) {
      return byId.has(id) ? byId.get(id) : null;
    },
    createElement(tag) {
      return makeElement("", tag);
    },
    addEventListener() {}
  };
}

function makeWindow(store) {
  return {
    ApexLeads: Leads, // the real CRM module, not a fake
    localStorage: store,
    addEventListener() {}
  };
}

function makeEvent(target) {
  return {
    target: target,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    }
  };
}

// ---------------------------------------------------------------------------
// Page script loading through loadPageScript (literal paths)
// ---------------------------------------------------------------------------

/** Resolved module file of one of the two permitted page scripts. */
function resolvePageScript(name) {
  if (name === "enquiry-page.js") {
    return require.resolve("../js/enquiry-page.js");
  }
  if (name === "leads-dashboard.js") {
    return require.resolve("../js/leads-dashboard.js");
  }
  throw new Error("Unknown page script: " + name);
}

/** Forgets a loaded page script so the next load runs it again. */
function resetPageScript(name) {
  delete require.cache[resolvePageScript(name)];
}

/** Runs one of the two permitted real page scripts. */
function loadPageScript(name) {
  if (name === "enquiry-page.js") {
    return require("../js/enquiry-page.js");
  }
  if (name === "leads-dashboard.js") {
    return require("../js/leads-dashboard.js");
  }
  throw new Error("Unknown page script: " + name);
}

/**
 * Installs the fake window and document as globals, runs the real page
 * script through loadPageScript (literal paths), runs the test body and
 * finally restores the previous globals.
 */
function withPage(name, fakeWindow, fakeDocument, body) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, "document");
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  try {
    resetPageScript(name);
    loadPageScript(name);
    body();
  } finally {
    resetPageScript(name);
    if (hadWindow) {
      globalThis.window = oldWindow;
    } else {
      delete globalThis.window;
    }
    if (hadDocument) {
      globalThis.document = oldDocument;
    } else {
      delete globalThis.document;
    }
  }
}

function buildEnquiryPage() {
  const doc = makeDocument();
  const form = doc.add(makeElement("enquiry-form", "form"));
  form.elements = {};
  Leads.FIELD_NAMES.forEach((field) => {
    const input = doc.add(makeElement(field, field === "enquiryType" ? "select" : "input"));
    input.name = field;
    form.elements[field] = input;
    doc.add(makeElement(field + "-error", "p")).hidden = true;
  });
  form.reset = () => {
    Leads.FIELD_NAMES.forEach((field) => {
      form.elements[field].value = "";
    });
  };
  const summary = doc.add(makeElement("enquiry-error-summary", "div"));
  summary.hidden = true;
  const success = doc.add(makeElement("enquiry-success", "p"));
  success.hidden = true;
  return { doc, form, summary, success };
}

function buildDashboard() {
  const doc = makeDocument();
  const parts = {};
  [
    "leads-controls",
    "leads-search",
    "status-filter",
    "leads-reset",
    "leads-count",
    "leads-empty",
    "leads-none",
    "leads-status",
    "leads-summary"
  ].forEach((id) => {
    parts[id] = doc.add(makeElement(id));
  });
  const list = makeElement("leads-list", "ul");
  let html = "";
  list.renders = 0;
  Object.defineProperty(list, "innerHTML", {
    get() {
      return html;
    },
    set(value) {
      list.renders += 1;
      html = String(value);
    }
  });
  doc.add(list);
  return { doc, parts, list };
}

/** Status marked "selected" in the rendered status selector of one lead. */
function shownStatus(html, leadId) {
  const start = html.indexOf('<select id="status-' + leadId + '"');
  if (start === -1) {
    return null;
  }
  const block = html.slice(start, html.indexOf("</select>", start));
  const found = /<option value="([^"]*)" selected>/.exec(block);
  return found ? found[1] : null;
}

function statusSelect(leadId, value) {
  const select = makeElement("status-" + leadId, "select");
  select.classList.add("lead-status-select");
  select.setAttribute("data-lead-id", leadId);
  select.value = value;
  return select;
}

function submitFilledEnquiryPage(store) {
  const page = buildEnquiryPage();
  let outcome = null;
  withPage("enquiry-page.js", makeWindow(store), page.doc, () => {
    // The real script initialised: enquiry types listed and submit handler bound.
    assert.equal(page.form.elements.enquiryType.children.length, Leads.ENQUIRY_TYPES.length);
    assert.equal(page.form.handlerCount("submit"), 1);

    const values = validEnquiry();
    assert.equal(Leads.validateEnquiry(values).valid, true, "the filled enquiry is fully valid");
    Leads.FIELD_NAMES.forEach((field) => {
      page.form.elements[field].value = values[field];
    });
    const event = makeEvent(page.form);
    page.form.fire("submit", event);
    outcome = {
      prevented: event.defaultPrevented,
      summaryHidden: page.summary.hidden,
      summaryFocused: page.summary.hasFocus,
      summaryHtml: page.summary.innerHTML,
      successHidden: page.success.hidden,
      successText: page.success.textContent,
      invalidFields: Leads.FIELD_NAMES.filter((field) => page.form.elements[field].getAttribute("aria-invalid") !== null)
    };
  });
  return outcome;
}

// ---------------------------------------------------------------------------
// Loader helpers
// ---------------------------------------------------------------------------

test("page script helpers permit only the two real page scripts", () => {
  assert.match(resolvePageScript("enquiry-page.js"), /enquiry-page\.js$/);
  assert.match(resolvePageScript("leads-dashboard.js"), /leads-dashboard\.js$/);
  for (const other of ["leads.js", "catalogue-page.js", "../js/enquiry-page.js", ""]) {
    assert.throws(() => resolvePageScript(other), Error);
    assert.throws(() => loadPageScript(other), Error);
    assert.throws(() => resetPageScript(other), Error);
  }
});

// ---------------------------------------------------------------------------
// Storage handling through the real module
// ---------------------------------------------------------------------------

test("[evidence T-20261205-351a37cab453 AC1] genuinely empty storage is told apart from corrupted or unreadable storage", () => {
  const empty = makeFakeStore();
  const emptyArray = makeFakeStore("[]");
  const corrupted = makeFakeStore(BROKEN_JSON);
  const unreadable = makeFakeStore(EXISTING_JSON, { breakReads: true });

  assert.deepEqual(Leads.inspectLeadStorage(empty), { ok: true, empty: true, problem: null, message: null });
  assert.equal(Leads.inspectLeadStorage(emptyArray).empty, true);
  assert.equal(Leads.inspectLeadStorage(emptyArray).ok, true);

  const corruptedInfo = Leads.inspectLeadStorage(corrupted);
  assert.equal(corruptedInfo.ok, false);
  assert.equal(corruptedInfo.empty, false);
  assert.equal(corruptedInfo.problem, "invalid-json");

  const unreadableInfo = Leads.inspectLeadStorage(unreadable);
  assert.equal(unreadableInfo.ok, false);
  assert.equal(unreadableInfo.empty, false);
  assert.equal(unreadableInfo.problem, "read-failed");

  assert.equal(Leads.submitEnquiry(empty, validEnquiry(), { id: "L-A101", now: CLOCK }).ok, true);
  assert.equal(Leads.submitEnquiry(corrupted, validEnquiry(), { id: "L-A102", now: CLOCK }).storageError, true);
  assert.equal(Leads.submitEnquiry(unreadable, validEnquiry(), { id: "L-A103", now: CLOCK }).storageError, true);
});

test("[evidence T-20261205-351a37cab453 AC2] missing storage data is read as an empty list", () => {
  const store = makeFakeStore();
  assert.equal(store.hasEntry(), false);

  const state = Leads.readStoredLeads(store);
  assert.equal(state.ok, true);
  assert.equal(state.empty, true);
  assert.equal(state.problem, null);
  assert.deepEqual(state.records, []);
  assert.deepEqual(Leads.loadLeads(store), []);

  const whitespace = makeFakeStore("   ");
  assert.equal(Leads.readStoredLeads(whitespace).ok, true);
  assert.deepEqual(Leads.loadLeads(whitespace), []);

  assert.equal(store.hasEntry(), false);
  assert.equal(store.writeAttempts, 0);
});

test("[evidence T-20261205-351a37cab453 AC3] read failure, bad JSON, non-array value and malformed record all make storage invalid for writes", () => {
  for (const item of invalidStores()) {
    const state = Leads.readStoredLeads(item.store);
    assert.equal(state.ok, false, item.label);
    assert.equal(state.problem, item.problem, item.label);

    const submitted = Leads.submitEnquiry(item.store, validEnquiry(), { id: "L-A301", now: CLOCK });
    assert.equal(submitted.ok, false, item.label);
    assert.equal(submitted.storageError, true, item.label);
    assert.equal(submitted.storageProblem, item.problem, item.label);

    const updated = Leads.updateLeadStatus(item.store, "L-F001", "Contacted", { now: CLOCK });
    assert.equal(updated.ok, false, item.label);
    assert.equal(updated.storageError, true, item.label);
    assert.equal(updated.storageProblem, item.problem, item.label);

    assert.equal(item.store.writeAttempts, 0, item.label + ": no write attempted");
  }
});

test("[evidence T-20261205-351a37cab453 AC4,AC18] malformed lead records survive attempted writes untouched", () => {
  const store = makeFakeStore(WITH_MALFORMED_JSON);

  const submitted = Leads.submitEnquiry(store, validEnquiry(), { id: "L-A401", now: CLOCK });
  assert.equal(submitted.ok, false);
  assert.equal(submitted.storageProblem, "malformed-record");

  const updated = Leads.updateLeadStatus(store, "L-F001", "Closed", { now: CLOCK });
  assert.equal(updated.ok, false);
  assert.equal(updated.storageProblem, "malformed-record");

  assert.equal(store.writeAttempts, 0);
  assert.equal(store.raw(), WITH_MALFORMED_JSON);
  const records = JSON.parse(store.raw());
  assert.equal(records.length, 2);
  assert.deepEqual(records[1], MALFORMED_RECORD);
});

test("[evidence T-20261205-351a37cab453 AC5] the original stored value is kept whenever storage is invalid", () => {
  for (const item of invalidStores()) {
    const before = item.store.raw();
    Leads.submitEnquiry(item.store, validEnquiry(), { id: "L-A501", now: CLOCK });
    Leads.updateLeadStatus(item.store, "L-F002", "Closed", { now: CLOCK });
    Leads.loadLeads(item.store);
    Leads.inspectLeadStorage(item.store);
    assert.equal(item.store.raw(), before, item.label);
    assert.equal(item.store.writeAttempts, 0, item.label);
  }
});

test("[evidence T-20261205-351a37cab453 AC6] submitEnquiry leaves corrupted or unreadable existing data in place", () => {
  const corrupted = makeFakeStore(BROKEN_JSON);
  const fromCorrupted = Leads.submitEnquiry(corrupted, validEnquiry(), { id: "L-A601", now: CLOCK });
  assert.equal(fromCorrupted.ok, false);
  assert.equal(fromCorrupted.lead, null);
  assert.equal(corrupted.writeAttempts, 0);
  assert.equal(corrupted.raw(), BROKEN_JSON);

  const unreadable = makeFakeStore(EXISTING_JSON, { breakReads: true });
  const fromUnreadable = Leads.submitEnquiry(unreadable, validEnquiry(), { id: "L-A602", now: CLOCK });
  assert.equal(fromUnreadable.ok, false);
  assert.equal(fromUnreadable.lead, null);
  assert.equal(unreadable.writeAttempts, 0);
  assert.equal(unreadable.raw(), EXISTING_JSON);
});

test("[evidence T-20261205-351a37cab453 AC7,AC20] updateLeadStatus refuses to change invalid stored data", () => {
  for (const item of invalidStores()) {
    const before = item.store.raw();
    const result = Leads.updateLeadStatus(item.store, "L-F001", "Qualified", { now: CLOCK });
    assert.equal(result.ok, false, item.label);
    assert.equal(result.lead, null, item.label);
    assert.equal(result.storageError, true, item.label);
    assert.equal(result.storageProblem, item.problem, item.label);
    assert.equal(item.store.writeAttempts, 0, item.label);
    assert.equal(item.store.raw(), before, item.label);
  }
});

test("[evidence T-20261205-351a37cab453 AC8] a clear failure result comes back when storage cannot safely be read or updated", () => {
  const cases = invalidStores().map((item) => ({ label: item.label, make: () => makeFakeStore(item.store.raw(), { breakReads: item.store.breakReads }) }));
  cases.push({ label: "write failure", make: () => makeFakeStore(EXISTING_JSON, { breakWrites: true }) });

  for (const item of cases) {
    const submitted = Leads.submitEnquiry(item.make(), validEnquiry(), { id: "L-A801", now: CLOCK });
    assert.equal(submitted.ok, false, item.label);
    assert.equal(submitted.storageError, true, item.label);
    assert.equal(submitted.lead, null, item.label);
    assert.match(submitted.message, /could not|no changes were saved/i, item.label);
    checkPlainLanguage(submitted.message, item.label + " (submit)");

    const updated = Leads.updateLeadStatus(item.make(), "L-F001", "Closed", { now: CLOCK });
    assert.equal(updated.ok, false, item.label);
    assert.equal(updated.storageError, true, item.label);
    assert.equal(updated.lead, null, item.label);
    assert.match(updated.error, /could not|no changes were saved/i, item.label);
    checkPlainLanguage(updated.error, item.label + " (update)");
  }
});

test("[evidence T-20261205-351a37cab453 AC9,AC14] a first-time submission into genuinely empty storage succeeds", () => {
  const store = makeFakeStore();
  const result = Leads.submitEnquiry(store, validEnquiry(), { id: "L-A901", now: CLOCK });

  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, {});
  assert.equal(result.storageError, undefined);
  assert.equal(result.lead.id, "L-A901");
  assert.equal(result.lead.status, "New");

  const records = JSON.parse(store.raw());
  assert.equal(records.length, 1);
  assert.equal(records[0].id, "L-A901");
  assert.equal(records[0].fullName, "Casey Fictional");
  assert.equal(records[0].company, "Fictional Gears BV");
  assert.equal(records[0].createdAt, CLOCK.toISOString());
});

test("[evidence T-20261205-351a37cab453 AC10,AC15] a new submission keeps every valid existing lead", () => {
  const store = makeFakeStore(EXISTING_JSON);
  const result = Leads.submitEnquiry(store, validEnquiry(), { id: "L-A1001", now: CLOCK });

  assert.equal(result.ok, true);
  const records = JSON.parse(store.raw());
  assert.equal(records.length, 3);
  assert.deepEqual(records.slice(0, 2), EXISTING);
  assert.equal(records[2].id, "L-A1001");
});

test("[evidence T-20261205-351a37cab453 AC10] a successful status update keeps the other leads unchanged", () => {
  const store = makeFakeStore(EXISTING_JSON);
  const result = Leads.updateLeadStatus(store, "L-F002", "Closed", { now: CLOCK });

  assert.equal(result.ok, true);
  assert.equal(result.lead.status, "Closed");
  const records = JSON.parse(store.raw());
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], EXISTING[0]);
  assert.deepEqual(records[1], Object.assign({}, EXISTING[1], { status: "Closed", updatedAt: CLOCK.toISOString() }));
});

test("[evidence T-20261205-351a37cab453 AC16] corrupted JSON in storage is never overwritten", () => {
  const corruptedText = "]] definitely { not json";
  const store = makeFakeStore(corruptedText);

  const submitted = Leads.submitEnquiry(store, validEnquiry(), { id: "L-A1601", now: CLOCK });
  const updated = Leads.updateLeadStatus(store, "L-F001", "Closed", { now: CLOCK });

  assert.equal(submitted.ok, false);
  assert.equal(submitted.storageProblem, "invalid-json");
  assert.equal(updated.ok, false);
  assert.equal(updated.storageProblem, "invalid-json");
  assert.equal(store.writeAttempts, 0);
  assert.equal(store.raw(), corruptedText);
});

test("[evidence T-20261205-351a37cab453 AC17] a non-array stored value is never overwritten", () => {
  const values = [NON_ARRAY_JSON, JSON.stringify({ id: "L-F001" }), "7", JSON.stringify("text"), "false", "null"];
  for (const value of values) {
    const store = makeFakeStore(value);
    const submitted = Leads.submitEnquiry(store, validEnquiry(), { id: "L-A1701", now: CLOCK });
    const updated = Leads.updateLeadStatus(store, "L-F001", "Closed", { now: CLOCK });

    assert.equal(submitted.ok, false, value);
    assert.equal(submitted.storageProblem, "not-array", value);
    assert.equal(updated.ok, false, value);
    assert.equal(updated.storageProblem, "not-array", value);
    assert.equal(store.writeAttempts, 0, value);
    assert.equal(store.raw(), value, value);
  }
});

test("[evidence T-20261205-351a37cab453 AC19] storage read failures leave the saved data intact", () => {
  const store = makeFakeStore(EXISTING_JSON, { breakReads: true });

  const submitted = Leads.submitEnquiry(store, validEnquiry(), { id: "L-A1901", now: CLOCK });
  const updated = Leads.updateLeadStatus(store, "L-F001", "Closed", { now: CLOCK });

  assert.equal(submitted.ok, false);
  assert.equal(submitted.storageProblem, "read-failed");
  assert.equal(updated.ok, false);
  assert.equal(updated.storageProblem, "read-failed");
  assert.equal(store.writeAttempts, 0);

  store.breakReads = false;
  assert.equal(store.getItem(STORE_KEY), EXISTING_JSON);
  assert.deepEqual(Leads.loadLeads(store).map((lead) => lead.id), ["L-F001", "L-F002"]);
});

test("[evidence T-20261205-351a37cab453 AC21] storage write failures are reported to the caller", () => {
  const submitStore = makeFakeStore(EXISTING_JSON, { breakWrites: true });
  const submitted = Leads.submitEnquiry(submitStore, validEnquiry(), { id: "L-A2101", now: CLOCK });
  assert.equal(submitted.ok, false);
  assert.equal(submitted.storageError, true);
  assert.equal(submitted.storageProblem, "write-failed");
  assert.equal(submitted.message, Leads.storageProblemMessage("write-failed"));
  assert.equal(submitStore.writeAttempts, 1);
  assert.equal(submitStore.raw(), EXISTING_JSON);

  const updateStore = makeFakeStore(EXISTING_JSON, { breakWrites: true });
  const updated = Leads.updateLeadStatus(updateStore, "L-F001", "Contacted", { now: CLOCK });
  assert.equal(updated.ok, false);
  assert.equal(updated.storageError, true);
  assert.equal(updated.storageProblem, "write-failed");
  assert.match(updated.error, /could not be saved/i);
  assert.equal(updateStore.writeAttempts, 1);
  assert.equal(updateStore.raw(), EXISTING_JSON);

  const emptyStore = makeFakeStore(undefined, { breakWrites: true });
  const first = Leads.submitEnquiry(emptyStore, validEnquiry(), { id: "L-A2102", now: CLOCK });
  assert.equal(first.ok, false);
  assert.equal(first.storageProblem, "write-failed");
  assert.equal(emptyStore.hasEntry(), false);
});

// ---------------------------------------------------------------------------
// Real enquiry page in a fake browser environment
// ---------------------------------------------------------------------------

function checkEnquiryPageFailure(store, problem) {
  const before = store.raw();
  const outcome = submitFilledEnquiryPage(store);

  assert.equal(outcome.prevented, true);
  assert.equal(outcome.summaryHidden, false);
  assert.equal(outcome.summaryFocused, true);
  const shown = textOf(outcome.summaryHtml);
  assert.match(shown, /Your enquiry could not be saved in this browser\./);
  assert.ok(
    shown.includes(textOf(Leads.escapeHtml(Leads.storageProblemMessage(problem)))),
    "plain-language explanation shown: " + shown
  );
  assert.equal(outcome.successHidden, true);
  assert.equal(outcome.successText, "");
  assert.deepEqual(outcome.invalidFields, []);
  checkPlainLanguage(shown, "enquiry page text");
  checkPlainLanguage(outcome.summaryHtml, "enquiry page markup");

  assert.equal(store.writeAttempts, 0);
  assert.equal(store.raw(), before);
}

test("[evidence T-20261205-351a37cab453 AC11,AC13] enquiry page shows a clear plain-language error when existing storage is unreadable", () => {
  checkEnquiryPageFailure(makeFakeStore(EXISTING_JSON, { breakReads: true }), "read-failed");
});

test("[evidence T-20261205-351a37cab453 AC11,AC13] enquiry page shows a clear plain-language error when existing storage is corrupted", () => {
  checkEnquiryPageFailure(makeFakeStore(BROKEN_JSON), "invalid-json");
});

// ---------------------------------------------------------------------------
// Real leads dashboard in a fake browser environment
// ---------------------------------------------------------------------------

test("[evidence T-20261205-351a37cab453 AC12,AC13] dashboard shows failure feedback and resets the selector when saving a status fails", () => {
  const store = makeFakeStore(EXISTING_JSON);
  const page = buildDashboard();

  withPage("leads-dashboard.js", makeWindow(store), page.doc, () => {
    assert.ok(page.list.renders >= 1);
    assert.equal(shownStatus(page.list.innerHTML, "L-F001"), "New");
    assert.equal(shownStatus(page.list.innerHTML, "L-F002"), "Qualified");
    assert.equal(page.list.handlerCount("change"), 1);

    // Stored data stays valid, but the browser now refuses to save.
    store.breakWrites = true;
    const rendersBefore = page.list.renders;
    page.list.fire("change", makeEvent(statusSelect("L-F002", "Closed")));

    const feedback = page.parts["leads-status"];
    assert.match(feedback.textContent, /could not be saved/i);
    assert.equal(feedback.classList.contains("catalogue-error"), true);
    assert.ok(page.list.renders > rendersBefore, "list re-rendered after the failed save");
    assert.equal(shownStatus(page.list.innerHTML, "L-F002"), "Qualified");
    assert.equal(shownStatus(page.list.innerHTML, "L-F001"), "New");
    checkPlainLanguage(feedback.textContent, "dashboard feedback");
  });

  assert.equal(store.writeAttempts, 1);
  assert.equal(store.raw(), EXISTING_JSON);
});

test("[evidence T-20261205-351a37cab453 AC13] dashboard feedback for an update refused on corrupted storage has no technical details", () => {
  const store = makeFakeStore(EXISTING_JSON);
  const page = buildDashboard();

  withPage("leads-dashboard.js", makeWindow(store), page.doc, () => {
    assert.equal(shownStatus(page.list.innerHTML, "L-F001"), "New");

    store.overwriteDirectly("{damaged");
    page.list.fire("change", makeEvent(statusSelect("L-F001", "Contacted")));

    const feedback = page.parts["leads-status"];
    assert.equal(feedback.textContent, Leads.storageProblemMessage("invalid-json"));
    assert.equal(feedback.classList.contains("catalogue-error"), true);
    checkPlainLanguage(feedback.textContent, "dashboard feedback");
  });

  assert.equal(store.writeAttempts, 0);
  assert.equal(store.raw(), "{damaged");
});

// ---------------------------------------------------------------------------
// End-to-end behaviour through the real CRM module functions
// ---------------------------------------------------------------------------

test("[evidence T-20261205-351a37cab453 AC22] submission, listing, status updates, search and filtering keep working end to end", () => {
  const store = makeFakeStore();

  const people = [
    { id: "L-E001", at: "2026-05-01T09:00:00.000Z", fullName: "Riley Pretend", email: "riley@example.com", company: "Pretend Pumps Ltd" },
    { id: "L-E002", at: "2026-05-02T09:00:00.000Z", fullName: "Jordan Notreal", email: "jordan@example.net", company: "Notreal Robotics AG" },
    { id: "L-E003", at: "2026-05-03T09:00:00.000Z", fullName: "Avery Sample", email: "avery@example.org", company: "Sample Steelworks SA" }
  ];
  for (const person of people) {
    const result = Leads.submitEnquiry(
      store,
      validEnquiry({ fullName: person.fullName, email: person.email, company: person.company }),
      { id: person.id, now: new Date(person.at) }
    );
    assert.equal(result.ok, true, person.id);
  }

  const rejected = Leads.submitEnquiry(store, validEnquiry({ phone: "abc" }));
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.phone);

  let leads = Leads.loadLeads(store);
  assert.deepEqual(leads.map((lead) => lead.id), ["L-E001", "L-E002", "L-E003"]);
  assert.ok(leads.every((lead) => lead.status === "New"));

  const changed = Leads.updateLeadStatus(store, "L-E001", "Contacted", { now: new Date("2026-05-04T09:00:00.000Z") });
  assert.equal(changed.ok, true);
  leads = Leads.loadLeads(store);
  assert.equal(Leads.findLeadById(leads, "L-E001").status, "Contacted");
  assert.equal(Leads.findLeadById(leads, "L-E002").status, "New");
  assert.deepEqual(Leads.countByStatus(leads), { New: 2, Contacted: 1, Qualified: 0, Closed: 0 });

  assert.deepEqual(Leads.searchLeads(leads, "jordan").map((lead) => lead.id), ["L-E002"]);
  assert.deepEqual(Leads.searchLeads(leads, "AVERY@EXAMPLE.ORG").map((lead) => lead.id), ["L-E003"]);
  assert.deepEqual(Leads.searchLeads(leads, "pumps").map((lead) => lead.id), ["L-E001"]);
  assert.equal(Leads.searchLeads(leads, "").length, 3);
  assert.equal(Leads.searchLeads(leads, "no-such-lead-anywhere").length, 0);

  assert.deepEqual(Leads.filterLeadsByStatus(leads, "Contacted").map((lead) => lead.id), ["L-E001"]);
  assert.deepEqual(Leads.filterLeadsByStatus(leads, "New").map((lead) => lead.id).sort(), ["L-E002", "L-E003"]);
  assert.equal(Leads.filterLeadsByStatus(leads, "all").length, 3);

  assert.deepEqual(Leads.queryLeads(leads, { query: "example", status: "New" }).map((lead) => lead.id), ["L-E003", "L-E002"]);
  assert.deepEqual(Leads.queryLeads(leads, { query: "", status: "" }).map((lead) => lead.id), ["L-E003", "L-E002", "L-E001"]);
});
