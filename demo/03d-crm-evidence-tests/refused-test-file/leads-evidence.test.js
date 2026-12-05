// Dedicated acceptance-evidence tests for the Apex Industrial Leads & CRM module
// (ticket T-20261205-21e3365a48f9).
//
// Uses only Node.js built-ins (node:test, node:assert, node:path) - no third-party
// packages, no network APIs, no process APIs and no eval.
// The CRM functions under test are always the real modules (js/leads.js,
// js/enquiry-page.js, js/leads-dashboard.js). Only browser APIs (DOM and
// localStorage) are replaced by minimal fakes defined in this file.
// All names, emails and companies below are fictional example data.
// Run with: node --test tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const Leads = require("../js/leads.js");

const ROOT = path.resolve(__dirname, "..");
const KEY = Leads.STORAGE_KEY;

// Technical error texts thrown by the fake storage. They must never reach users.
const TECH_READ_ERROR = "SecurityError: simulated getItem failure at FakeStorage.getItem (fake-storage.js:12:7)";
const TECH_WRITE_ERROR = "QuotaExceededError: simulated setItem failure at FakeStorage.setItem (fake-storage.js:21:7)";

// Patterns that indicate technical error details or stack traces.
const TECHNICAL_DETAIL_PATTERN =
  /SyntaxError|TypeError|RangeError|SecurityError|QuotaExceeded|Error:|Unexpected token|JSON\.parse|stack|\bat\s+\S+\s+\(|\.js:\d+|fake-storage|simulated|read-failed|invalid-json|not-array|malformed-record|write-failed/i;

// ---------------------------------------------------------------------------
// Helpers (defined here; tests/leads.test.js is intentionally not imported).
// ---------------------------------------------------------------------------

/**
 * Minimal fake of window.localStorage. Reads and writes can be made to fail
 * by setting failRead / failWrite. peek() inspects the underlying data
 * without going through getItem, so it also works while reads fail.
 */
function createFakeStorage(initialValue, options) {
  const opts = options || {};
  const data = new Map();
  if (initialValue !== undefined) {
    data.set(KEY, initialValue);
  }
  const storage = {
    failRead: Boolean(opts.failRead),
    failWrite: Boolean(opts.failWrite),
    setItemCalls: 0,
    getItem(key) {
      if (storage.failRead) {
        throw new Error(TECH_READ_ERROR);
      }
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      storage.setItemCalls += 1;
      if (storage.failWrite) {
        throw new Error(TECH_WRITE_ERROR);
      }
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
    peek(key) {
      const k = key === undefined ? KEY : key;
      return data.has(k) ? data.get(k) : null;
    },
    hasKey(key) {
      return data.has(key === undefined ? KEY : key);
    }
  };
  return storage;
}

function sampleEnquiry(overrides) {
  return Object.assign(
    {
      fullName: "Jamie Example",
      email: "jamie@example.com",
      phone: "+44 20 7946 0000",
      company: "Example Fabrication Ltd",
      enquiryType: "Request a quote",
      message: "Please send a quote for one hydraulic press."
    },
    overrides || {}
  );
}

function sampleLead(id, overrides) {
  return Object.assign(
    {
      id: id,
      fullName: "Alex Sample",
      email: "alex.sample@example.com",
      phone: "+1 555 010 0000",
      company: "Sample Metals Inc",
      enquiryType: "Product information",
      message: "Interested in the conveyor system catalogue entry.",
      status: "New",
      createdAt: "2026-01-01T09:00:00.000Z",
      updatedAt: "2026-01-01T09:00:00.000Z"
    },
    overrides || {}
  );
}

const VALID_LEADS = [
  sampleLead("L-1001", { fullName: "Alex Sample", email: "alex.sample@example.com", company: "Sample Metals Inc" }),
  sampleLead("L-1002", {
    fullName: "Robin Placeholder",
    email: "robin@example.org",
    company: "Placeholder Plastics GmbH",
    status: "Contacted",
    createdAt: "2026-01-02T09:00:00.000Z",
    updatedAt: "2026-01-02T09:00:00.000Z"
  })
];
const VALID_JSON = JSON.stringify(VALID_LEADS);
const MALFORMED_JSON = JSON.stringify([VALID_LEADS[0], { fullName: "Record without id", status: "New" }]);
const FIXED_NOW = new Date("2026-02-01T12:00:00.000Z");

/** Every kind of invalid stored data named in the ticket. */
const INVALID_STORAGE_CASES = [
  {
    name: "storage read failure",
    problem: "read-failed",
    create: () => createFakeStorage(VALID_JSON, { failRead: true })
  },
  {
    name: "corrupted JSON",
    problem: "invalid-json",
    create: () => createFakeStorage('[{"id":"L-1001","fullName":"Alex Sa')
  },
  {
    name: "non-array stored value",
    problem: "not-array",
    create: () => createFakeStorage(JSON.stringify({ id: "L-1001", fullName: "Alex Sample" }))
  },
  {
    name: "malformed lead record",
    problem: "malformed-record",
    create: () => createFakeStorage(MALFORMED_JSON)
  }
];

function assertNoTechnicalDetails(text, context) {
  assert.equal(typeof text, "string", context + ": message must be text");
  assert.ok(!TECHNICAL_DETAIL_PATTERN.test(text), context + ": message exposes technical details: " + text);
  assert.ok(!text.includes(TECH_READ_ERROR), context + ": message contains the thrown read error");
  assert.ok(!text.includes(TECH_WRITE_ERROR), context + ": message contains the thrown write error");
}

function stripTags(html) {
  return String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Minimal fake browser environment (DOM + window) for running page scripts.
// ---------------------------------------------------------------------------

function createFakeElement(id, tagName) {
  const attributes = {};
  const listeners = {};
  const classes = new Set();
  const element = {
    id: id || "",
    tagName: (tagName || "div").toUpperCase(),
    name: "",
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    focused: false,
    children: [],
    classList: {
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      },
      contains(name) {
        return classes.has(name);
      },
      toggle(name, force) {
        const on = force === undefined ? !classes.has(name) : Boolean(force);
        if (on) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
        return on;
      }
    },
    setAttribute(name, value) {
      attributes[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null;
    },
    removeAttribute(name) {
      delete attributes[name];
    },
    appendChild(child) {
      element.children.push(child);
      return child;
    },
    addEventListener(type, handler) {
      (listeners[type] = listeners[type] || []).push(handler);
    },
    dispatch(type, event) {
      (listeners[type] || []).forEach((handler) => handler(event));
    },
    listenerCount(type) {
      return (listeners[type] || []).length;
    },
    focus() {
      element.focused = true;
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
  return element;
}

function createFakeDocument() {
  const registry = {};
  return {
    readyState: "complete",
    register(element) {
      registry[element.id] = element;
      return element;
    },
    getElementById(id) {
      return Object.prototype.hasOwnProperty.call(registry, id) ? registry[id] : null;
    },
    createElement(tagName) {
      return createFakeElement("", tagName);
    },
    addEventListener() {}
  };
}

function createFakeWindow(storage) {
  const listeners = {};
  return {
    ApexLeads: Leads, // the real CRM module
    localStorage: storage,
    addEventListener(type, handler) {
      (listeners[type] = listeners[type] || []).push(handler);
    }
  };
}

function createFakeEvent(target) {
  return {
    target: target,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    }
  };
}

/**
 * Installs the fake window/document as globals, loads and runs the real page
 * script with require (no eval), runs the test body, then restores globals.
 */
function withPageScript(scriptName, fakeWindow, fakeDocument, body) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, "document");
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const scriptPath = path.join(ROOT, "js", scriptName);
  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  try {
    delete require.cache[require.resolve(scriptPath)];
    require(scriptPath);
    body();
  } finally {
    delete require.cache[require.resolve(scriptPath)];
    if (hadWindow) {
      globalThis.window = previousWindow;
    } else {
      delete globalThis.window;
    }
    if (hadDocument) {
      globalThis.document = previousDocument;
    } else {
      delete globalThis.document;
    }
  }
}

/** Builds the fake DOM the real js/enquiry-page.js expects. */
function createEnquiryPageDom() {
  const doc = createFakeDocument();
  const form = doc.register(createFakeElement("enquiry-form", "form"));
  form.elements = {};
  Leads.FIELD_NAMES.forEach((name) => {
    const input = doc.register(createFakeElement(name, name === "enquiryType" ? "select" : "input"));
    input.name = name;
    form.elements[name] = input;
    const error = doc.register(createFakeElement(name + "-error", "p"));
    error.hidden = true;
  });
  form.reset = function () {
    Leads.FIELD_NAMES.forEach((name) => {
      form.elements[name].value = "";
    });
  };
  const summary = doc.register(createFakeElement("enquiry-error-summary", "div"));
  summary.hidden = true;
  const success = doc.register(createFakeElement("enquiry-success", "p"));
  success.hidden = true;
  return { doc, form, summary, success };
}

/** Builds the fake DOM the real js/leads-dashboard.js expects. */
function createDashboardDom() {
  const doc = createFakeDocument();
  const ids = [
    "leads-controls",
    "leads-search",
    "status-filter",
    "leads-reset",
    "leads-count",
    "leads-empty",
    "leads-none",
    "leads-status",
    "leads-summary"
  ];
  const els = {};
  ids.forEach((id) => {
    els[id] = doc.register(createFakeElement(id));
  });
  // The lead list counts how often the script re-renders it.
  const list = createFakeElement("leads-list", "ul");
  let listHtml = "";
  list.renderCount = 0;
  Object.defineProperty(list, "innerHTML", {
    get() {
      return listHtml;
    },
    set(value) {
      list.renderCount += 1;
      listHtml = String(value);
    }
  });
  doc.register(list);
  els["leads-list"] = list;
  return { doc, els, list };
}

/** Returns the status marked as selected in a lead card's status selector. */
function selectedStatusInCard(html, leadId) {
  const start = html.indexOf('<select id="status-' + leadId + '"');
  if (start === -1) {
    return null;
  }
  const end = html.indexOf("</select>", start);
  const selectHtml = html.slice(start, end);
  const match = /<option value="([^"]*)" selected>/.exec(selectHtml);
  return match ? match[1] : null;
}

/** Fake <select> element the user changed on the dashboard. */
function createChangedStatusSelect(leadId, newValue) {
  const select = createFakeElement("status-" + leadId, "select");
  select.classList.add("lead-status-select");
  select.setAttribute("data-lead-id", leadId);
  select.value = newValue;
  return select;
}

// ---------------------------------------------------------------------------
// Storage handling
// ---------------------------------------------------------------------------

test("[evidence T-20261205-21e3365a48f9 AC1] empty storage is distinguished from corrupted or unreadable storage", () => {
  const missing = createFakeStorage();
  const emptyList = createFakeStorage("[]");
  const corrupted = createFakeStorage("{not json");
  const unreadable = createFakeStorage(VALID_JSON, { failRead: true });

  const missingState = Leads.inspectLeadStorage(missing);
  assert.equal(missingState.ok, true);
  assert.equal(missingState.empty, true);
  assert.equal(missingState.problem, null);

  const emptyListState = Leads.inspectLeadStorage(emptyList);
  assert.equal(emptyListState.ok, true);
  assert.equal(emptyListState.empty, true);

  const corruptedState = Leads.inspectLeadStorage(corrupted);
  assert.equal(corruptedState.ok, false);
  assert.equal(corruptedState.empty, false);
  assert.equal(corruptedState.problem, "invalid-json");

  const unreadableState = Leads.inspectLeadStorage(unreadable);
  assert.equal(unreadableState.ok, false);
  assert.equal(unreadableState.empty, false);
  assert.equal(unreadableState.problem, "read-failed");

  // The difference also governs writes: empty storage accepts a submission,
  // corrupted and unreadable storage do not.
  assert.equal(Leads.submitEnquiry(missing, sampleEnquiry(), { id: "L-2001", now: FIXED_NOW }).ok, true);
  const corruptedResult = Leads.submitEnquiry(corrupted, sampleEnquiry(), { id: "L-2002", now: FIXED_NOW });
  assert.equal(corruptedResult.ok, false);
  assert.equal(corruptedResult.storageError, true);
  const unreadableResult = Leads.submitEnquiry(unreadable, sampleEnquiry(), { id: "L-2003", now: FIXED_NOW });
  assert.equal(unreadableResult.ok, false);
  assert.equal(unreadableResult.storageError, true);
});

test("[evidence T-20261205-21e3365a48f9 AC2] missing storage data is treated as an empty list", () => {
  const missing = createFakeStorage();
  assert.equal(missing.hasKey(), false);

  const state = Leads.readStoredLeads(missing);
  assert.equal(state.ok, true);
  assert.equal(state.empty, true);
  assert.deepEqual(state.records, []);
  assert.deepEqual(Leads.loadLeads(missing), []);

  const blank = createFakeStorage("");
  const blankState = Leads.readStoredLeads(blank);
  assert.equal(blankState.ok, true);
  assert.equal(blankState.empty, true);
  assert.deepEqual(Leads.loadLeads(blank), []);

  // Reading never creates or changes storage.
  assert.equal(missing.hasKey(), false);
  assert.equal(missing.setItemCalls, 0);
});

test("[evidence T-20261205-21e3365a48f9 AC3] stored data is invalid for writes on read failure, bad JSON, non-array value or malformed record", () => {
  for (const scenario of INVALID_STORAGE_CASES) {
    const storage = scenario.create();
    const state = Leads.readStoredLeads(storage);
    assert.equal(state.ok, false, scenario.name + ": readStoredLeads.ok");
    assert.equal(state.problem, scenario.problem, scenario.name + ": problem");

    const submitResult = Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-3001", now: FIXED_NOW });
    assert.equal(submitResult.ok, false, scenario.name + ": submitEnquiry.ok");
    assert.equal(submitResult.storageError, true, scenario.name + ": submitEnquiry.storageError");
    assert.equal(submitResult.storageProblem, scenario.problem, scenario.name + ": submitEnquiry.storageProblem");

    const updateResult = Leads.updateLeadStatus(storage, "L-1001", "Qualified", { now: FIXED_NOW });
    assert.equal(updateResult.ok, false, scenario.name + ": updateLeadStatus.ok");
    assert.equal(updateResult.storageError, true, scenario.name + ": updateLeadStatus.storageError");
    assert.equal(updateResult.storageProblem, scenario.problem, scenario.name + ": updateLeadStatus.storageProblem");

    assert.equal(storage.setItemCalls, 0, scenario.name + ": no write attempted");
  }
});

test("[evidence T-20261205-21e3365a48f9 AC4,AC18] malformed lead records are not silently discarded during writes", () => {
  const storage = createFakeStorage(MALFORMED_JSON);

  const submitResult = Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-4001", now: FIXED_NOW });
  assert.equal(submitResult.ok, false);
  assert.equal(submitResult.storageProblem, "malformed-record");

  const updateResult = Leads.updateLeadStatus(storage, "L-1001", "Closed", { now: FIXED_NOW });
  assert.equal(updateResult.ok, false);
  assert.equal(updateResult.storageProblem, "malformed-record");

  assert.equal(storage.setItemCalls, 0);
  assert.equal(storage.peek(), MALFORMED_JSON);
  const stored = JSON.parse(storage.peek());
  assert.equal(stored.length, 2);
  assert.deepEqual(stored[1], { fullName: "Record without id", status: "New" });
});

test("[evidence T-20261205-21e3365a48f9 AC5] the original stored value is preserved whenever storage is invalid", () => {
  for (const scenario of INVALID_STORAGE_CASES) {
    const storage = scenario.create();
    const original = storage.peek();

    Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-5001", now: FIXED_NOW });
    Leads.updateLeadStatus(storage, "L-1001", "Contacted", { now: FIXED_NOW });
    Leads.loadLeads(storage);
    Leads.inspectLeadStorage(storage);

    assert.equal(storage.peek(), original, scenario.name + ": stored value changed");
    assert.equal(storage.setItemCalls, 0, scenario.name + ": write attempted");
  }
});

test("[evidence T-20261205-21e3365a48f9 AC6] submitEnquiry does not overwrite existing corrupted or unreadable data", () => {
  const corruptedText = '[{"id":"L-1001","fullName":"Alex Sa';
  const corrupted = createFakeStorage(corruptedText);
  const corruptedResult = Leads.submitEnquiry(corrupted, sampleEnquiry(), { id: "L-6001", now: FIXED_NOW });
  assert.equal(corruptedResult.ok, false);
  assert.equal(corruptedResult.lead, null);
  assert.equal(corrupted.setItemCalls, 0);
  assert.equal(corrupted.peek(), corruptedText);

  const unreadable = createFakeStorage(VALID_JSON, { failRead: true });
  const unreadableResult = Leads.submitEnquiry(unreadable, sampleEnquiry(), { id: "L-6002", now: FIXED_NOW });
  assert.equal(unreadableResult.ok, false);
  assert.equal(unreadableResult.lead, null);
  assert.equal(unreadable.setItemCalls, 0);
  assert.equal(unreadable.peek(), VALID_JSON);
});

test("[evidence T-20261205-21e3365a48f9 AC7,AC20] updateLeadStatus refuses to modify invalid stored data", () => {
  for (const scenario of INVALID_STORAGE_CASES) {
    const storage = scenario.create();
    const original = storage.peek();
    const result = Leads.updateLeadStatus(storage, "L-1001", "Qualified", { now: FIXED_NOW });
    assert.equal(result.ok, false, scenario.name);
    assert.equal(result.lead, null, scenario.name);
    assert.equal(result.storageError, true, scenario.name);
    assert.equal(storage.setItemCalls, 0, scenario.name);
    assert.equal(storage.peek(), original, scenario.name);
  }
});

test("[evidence T-20261205-21e3365a48f9 AC8] a clear failure result is returned when storage cannot safely be read or updated", () => {
  const failingStorages = INVALID_STORAGE_CASES.map((scenario) => ({ name: scenario.name, create: scenario.create })).concat([
    { name: "storage write failure", create: () => createFakeStorage(VALID_JSON, { failWrite: true }) }
  ]);

  for (const scenario of failingStorages) {
    const submitResult = Leads.submitEnquiry(scenario.create(), sampleEnquiry(), { id: "L-8001", now: FIXED_NOW });
    assert.equal(submitResult.ok, false, scenario.name);
    assert.equal(submitResult.storageError, true, scenario.name);
    assert.equal(submitResult.lead, null, scenario.name);
    assert.ok(submitResult.message.length > 0, scenario.name + ": submit message");
    assert.match(submitResult.message, /could not|no changes were saved/i, scenario.name);
    assertNoTechnicalDetails(submitResult.message, scenario.name + " submit");

    const updateResult = Leads.updateLeadStatus(scenario.create(), "L-1001", "Closed", { now: FIXED_NOW });
    assert.equal(updateResult.ok, false, scenario.name);
    assert.equal(updateResult.storageError, true, scenario.name);
    assert.equal(updateResult.lead, null, scenario.name);
    assert.ok(updateResult.error.length > 0, scenario.name + ": update error");
    assert.match(updateResult.error, /could not|no changes were saved/i, scenario.name);
    assertNoTechnicalDetails(updateResult.error, scenario.name + " update");
  }
});

test("[evidence T-20261205-21e3365a48f9 AC9,AC14] a first-time submission succeeds when storage is genuinely empty", () => {
  const storage = createFakeStorage();
  const result = Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-9001", now: FIXED_NOW });

  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, {});
  assert.equal(result.lead.id, "L-9001");
  assert.equal(result.lead.status, "New");
  assert.equal(result.storageError, undefined);

  const stored = JSON.parse(storage.peek());
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, "L-9001");
  assert.equal(stored[0].fullName, "Jamie Example");
  assert.equal(stored[0].email, "jamie@example.com");
  assert.equal(stored[0].createdAt, FIXED_NOW.toISOString());
});

test("[evidence T-20261205-21e3365a48f9 AC10,AC15] a submission succeeds while preserving all valid existing leads", () => {
  const storage = createFakeStorage(VALID_JSON);
  const result = Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-1003", now: FIXED_NOW });

  assert.equal(result.ok, true);
  const stored = JSON.parse(storage.peek());
  assert.equal(stored.length, 3);
  assert.deepEqual(stored.slice(0, 2), VALID_LEADS);
  assert.equal(stored[2].id, "L-1003");
});

test("[evidence T-20261205-21e3365a48f9 AC10] a status update preserves all other valid existing leads", () => {
  const storage = createFakeStorage(VALID_JSON);
  const result = Leads.updateLeadStatus(storage, "L-1001", "Qualified", { now: FIXED_NOW });

  assert.equal(result.ok, true);
  assert.equal(result.lead.status, "Qualified");
  const stored = JSON.parse(storage.peek());
  assert.equal(stored.length, 2);
  assert.equal(stored[0].status, "Qualified");
  assert.equal(stored[0].updatedAt, FIXED_NOW.toISOString());
  const expectedFirst = Object.assign({}, VALID_LEADS[0], { status: "Qualified", updatedAt: FIXED_NOW.toISOString() });
  assert.deepEqual(stored[0], expectedFirst);
  assert.deepEqual(stored[1], VALID_LEADS[1]);
});

test("[evidence T-20261205-21e3365a48f9 AC16] corrupted JSON in storage is not overwritten", () => {
  const corruptedText = "{{ this is not JSON ]";
  const storage = createFakeStorage(corruptedText);

  const submitResult = Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-1601", now: FIXED_NOW });
  const updateResult = Leads.updateLeadStatus(storage, "L-1001", "Closed", { now: FIXED_NOW });

  assert.equal(submitResult.ok, false);
  assert.equal(submitResult.storageProblem, "invalid-json");
  assert.equal(updateResult.ok, false);
  assert.equal(updateResult.storageProblem, "invalid-json");
  assert.equal(storage.setItemCalls, 0);
  assert.equal(storage.peek(), corruptedText);
});

test("[evidence T-20261205-21e3365a48f9 AC17] a non-array stored value is not overwritten", () => {
  const nonArrayValues = [
    JSON.stringify({ leads: VALID_LEADS }),
    JSON.stringify({ id: "L-1001" }),
    "42",
    JSON.stringify("a plain string"),
    "true",
    "null"
  ];
  for (const value of nonArrayValues) {
    const storage = createFakeStorage(value);

    const submitResult = Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-1701", now: FIXED_NOW });
    const updateResult = Leads.updateLeadStatus(storage, "L-1001", "Closed", { now: FIXED_NOW });

    assert.equal(submitResult.ok, false, value);
    assert.equal(submitResult.storageProblem, "not-array", value);
    assert.equal(updateResult.ok, false, value);
    assert.equal(updateResult.storageProblem, "not-array", value);
    assert.equal(storage.setItemCalls, 0, value);
    assert.equal(storage.peek(), value, value);
  }
});

test("[evidence T-20261205-21e3365a48f9 AC19] storage read failures do not overwrite data", () => {
  const storage = createFakeStorage(VALID_JSON, { failRead: true });

  const submitResult = Leads.submitEnquiry(storage, sampleEnquiry(), { id: "L-1901", now: FIXED_NOW });
  const updateResult = Leads.updateLeadStatus(storage, "L-1001", "Closed", { now: FIXED_NOW });

  assert.equal(submitResult.ok, false);
  assert.equal(submitResult.storageProblem, "read-failed");
  assert.equal(updateResult.ok, false);
  assert.equal(updateResult.storageProblem, "read-failed");
  assert.equal(storage.setItemCalls, 0);

  // Once storage becomes readable again, the original data is intact.
  storage.failRead = false;
  assert.equal(storage.getItem(KEY), VALID_JSON);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), VALID_LEADS);
});

test("[evidence T-20261205-21e3365a48f9 AC21] storage write failures are reported", () => {
  const submitStorage = createFakeStorage(VALID_JSON, { failWrite: true });
  const submitResult = Leads.submitEnquiry(submitStorage, sampleEnquiry(), { id: "L-2101", now: FIXED_NOW });
  assert.equal(submitResult.ok, false);
  assert.equal(submitResult.storageError, true);
  assert.equal(submitResult.storageProblem, "write-failed");
  assert.equal(submitResult.message, Leads.storageProblemMessage("write-failed"));
  assert.equal(submitStorage.setItemCalls, 1);
  assert.equal(submitStorage.peek(), VALID_JSON);

  const updateStorage = createFakeStorage(VALID_JSON, { failWrite: true });
  const updateResult = Leads.updateLeadStatus(updateStorage, "L-1001", "Qualified", { now: FIXED_NOW });
  assert.equal(updateResult.ok, false);
  assert.equal(updateResult.storageError, true);
  assert.equal(updateResult.storageProblem, "write-failed");
  assert.match(updateResult.error, /could not be saved/i);
  assert.equal(updateStorage.setItemCalls, 1);
  assert.equal(updateStorage.peek(), VALID_JSON);

  const emptyStorage = createFakeStorage(undefined, { failWrite: true });
  const firstResult = Leads.submitEnquiry(emptyStorage, sampleEnquiry(), { id: "L-2102", now: FIXED_NOW });
  assert.equal(firstResult.ok, false);
  assert.equal(firstResult.storageProblem, "write-failed");
  assert.equal(emptyStorage.hasKey(), false);
});

// R5: refusal of unsafe updates (invalid status or unknown lead) - not tied to a specific criterion.
test("status updates refuse an invalid status or an unknown lead and leave storage unchanged", () => {
  const storage = createFakeStorage(VALID_JSON);

  const badStatus = Leads.updateLeadStatus(storage, "L-1001", "Deleted", { now: FIXED_NOW });
  assert.equal(badStatus.ok, false);
  assert.equal(badStatus.lead, null);
  assert.match(badStatus.error, /Invalid status/);

  const unknownLead = Leads.updateLeadStatus(storage, "L-9999", "Closed", { now: FIXED_NOW });
  assert.equal(unknownLead.ok, false);
  assert.equal(unknownLead.lead, null);
  assert.match(unknownLead.error, /not found/);

  assert.equal(storage.setItemCalls, 0);
  assert.equal(storage.peek(), VALID_JSON);
});

// ---------------------------------------------------------------------------
// Enquiry page (real js/enquiry-page.js in a fake browser environment)
// ---------------------------------------------------------------------------

function runEnquiryPageSaveFailure(storage, expectedProblem) {
  const original = storage.peek();
  const dom = createEnquiryPageDom();
  const fakeWindow = createFakeWindow(storage);

  withPageScript("enquiry-page.js", fakeWindow, dom.doc, () => {
    // The real script initialised itself: enquiry types were populated and a submit handler bound.
    assert.equal(dom.form.elements.enquiryType.children.length, Leads.ENQUIRY_TYPES.length);
    assert.equal(dom.form.listenerCount("submit"), 1);

    const values = sampleEnquiry();
    Leads.FIELD_NAMES.forEach((name) => {
      dom.form.elements[name].value = values[name];
    });

    const event = createFakeEvent(dom.form);
    dom.form.dispatch("submit", event);

    assert.equal(event.defaultPrevented, true);
    // Clear, user-facing feedback is shown.
    assert.equal(dom.summary.hidden, false);
    assert.equal(dom.summary.focused, true);
    const shownText = stripTags(dom.summary.innerHTML);
    assert.match(shownText, /Your enquiry could not be saved in this browser\./);
    assert.ok(
      shownText.includes(stripTags(Leads.escapeHtml(Leads.storageProblemMessage(expectedProblem)))),
      "the plain-language storage explanation is shown: " + shownText
    );
    // No success message and no field errors for a valid form.
    assert.equal(dom.success.hidden, true);
    assert.equal(dom.success.textContent, "");
    Leads.FIELD_NAMES.forEach((name) => {
      assert.equal(dom.form.elements[name].getAttribute("aria-invalid"), null);
    });
    // No technical error details or stack traces.
    assertNoTechnicalDetails(shownText, "enquiry page");
    assertNoTechnicalDetails(dom.summary.innerHTML, "enquiry page html");
  });

  // Existing data is left untouched.
  assert.equal(storage.setItemCalls, 0);
  assert.equal(storage.peek(), original);
}

test("[evidence T-20261205-21e3365a48f9 AC11,AC13] enquiry page shows a clear error without technical details when storage is unreadable", () => {
  runEnquiryPageSaveFailure(createFakeStorage(VALID_JSON, { failRead: true }), "read-failed");
});

test("[evidence T-20261205-21e3365a48f9 AC11,AC13] enquiry page shows a clear error without technical details when stored data is corrupted", () => {
  runEnquiryPageSaveFailure(createFakeStorage('[{"id":"L-1001",'), "invalid-json");
});

// ---------------------------------------------------------------------------
// Leads dashboard (real js/leads-dashboard.js in a fake browser environment)
// ---------------------------------------------------------------------------

test("[evidence T-20261205-21e3365a48f9 AC12,AC13] dashboard shows failure feedback and resets the status selector when a status update cannot be saved", () => {
  const storage = createFakeStorage(VALID_JSON);
  const dom = createDashboardDom();
  const fakeWindow = createFakeWindow(storage);

  withPageScript("leads-dashboard.js", fakeWindow, dom.doc, () => {
    // The real script rendered the saved leads with their saved statuses.
    assert.ok(dom.list.renderCount >= 1);
    assert.equal(selectedStatusInCard(dom.list.innerHTML, "L-1001"), "New");
    assert.equal(selectedStatusInCard(dom.list.innerHTML, "L-1002"), "Contacted");
    assert.equal(dom.list.listenerCount("change"), 1);

    // The browser now refuses writes, and the user changes L-1002 to "Closed".
    storage.failWrite = true;
    const rendersBefore = dom.list.renderCount;
    const select = createChangedStatusSelect("L-1002", "Closed");
    dom.list.dispatch("change", createFakeEvent(select));

    // Appropriate failure feedback is shown.
    const status = dom.els["leads-status"];
    assert.match(status.textContent, /could not be saved/i);
    assert.equal(status.classList.contains("catalogue-error"), true);
    // The list was re-rendered and the selector shows the saved status again.
    assert.ok(dom.list.renderCount > rendersBefore, "list re-rendered after the failed update");
    assert.equal(selectedStatusInCard(dom.list.innerHTML, "L-1002"), "Contacted");
    assert.equal(selectedStatusInCard(dom.list.innerHTML, "L-1001"), "New");
    // No technical error details.
    assertNoTechnicalDetails(status.textContent, "dashboard status");
  });

  assert.equal(storage.setItemCalls, 1);
  assert.equal(storage.peek(), VALID_JSON);
});

test("[evidence T-20261205-21e3365a48f9 AC13] dashboard feedback for a refused update on corrupted storage has no technical details", () => {
  const storage = createFakeStorage(VALID_JSON);
  const dom = createDashboardDom();
  const fakeWindow = createFakeWindow(storage);

  withPageScript("leads-dashboard.js", fakeWindow, dom.doc, () => {
    assert.equal(selectedStatusInCard(dom.list.innerHTML, "L-1001"), "New");

    // Storage is corrupted (e.g. by another tab) before the user changes a status.
    storage.removeItem(KEY);
    storage.setItem(KEY, "{corrupted");
    storage.setItemCalls = 0;

    dom.list.dispatch("change", createFakeEvent(createChangedStatusSelect("L-1001", "Qualified")));

    const status = dom.els["leads-status"];
    assert.equal(status.textContent, Leads.storageProblemMessage("invalid-json"));
    assert.equal(status.classList.contains("catalogue-error"), true);
    assertNoTechnicalDetails(status.textContent, "dashboard status");
  });

  assert.equal(storage.setItemCalls, 0);
  assert.equal(storage.peek(), "{corrupted");
});

// ---------------------------------------------------------------------------
// End-to-end CRM behaviour through the real module functions
// ---------------------------------------------------------------------------

test("[evidence T-20261205-21e3365a48f9 AC22] existing CRM functionality keeps working: submission, listing, status updates, search and filtering", () => {
  const storage = createFakeStorage();

  const first = Leads.submitEnquiry(
    storage,
    sampleEnquiry({ fullName: "Jamie Example", email: "jamie@example.com", company: "Example Fabrication Ltd" }),
    { id: "L-2201", now: new Date("2026-03-01T08:00:00.000Z") }
  );
  const second = Leads.submitEnquiry(
    storage,
    sampleEnquiry({ fullName: "Taylor Testcase", email: "taylor@example.net", company: "Testcase Tooling BV" }),
    { id: "L-2202", now: new Date("2026-03-02T08:00:00.000Z") }
  );
  const third = Leads.submitEnquiry(
    storage,
    sampleEnquiry({ fullName: "Morgan Demo", email: "morgan@example.org", company: "Demo Robotics SA" }),
    { id: "L-2203", now: new Date("2026-03-03T08:00:00.000Z") }
  );
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(third.ok, true);

  // Invalid enquiries are still rejected with field errors.
  const invalid = Leads.submitEnquiry(storage, sampleEnquiry({ email: "not-an-email" }));
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.email);

  // Listing.
  let leads = Leads.loadLeads(storage);
  assert.deepEqual(leads.map((lead) => lead.id), ["L-2201", "L-2202", "L-2203"]);
  assert.ok(leads.every((lead) => lead.status === "New"));

  // Status updates.
  const updated = Leads.updateLeadStatus(storage, "L-2202", "Qualified", { now: new Date("2026-03-04T08:00:00.000Z") });
  assert.equal(updated.ok, true);
  leads = Leads.loadLeads(storage);
  assert.equal(Leads.findLeadById(leads, "L-2202").status, "Qualified");
  assert.equal(Leads.findLeadById(leads, "L-2201").status, "New");
  assert.deepEqual(Leads.countByStatus(leads), { New: 2, Contacted: 0, Qualified: 1, Closed: 0 });

  // Search by name, email and company (case-insensitive).
  assert.deepEqual(Leads.searchLeads(leads, "taylor").map((lead) => lead.id), ["L-2202"]);
  assert.deepEqual(Leads.searchLeads(leads, "MORGAN@EXAMPLE.ORG").map((lead) => lead.id), ["L-2203"]);
  assert.deepEqual(Leads.searchLeads(leads, "fabrication").map((lead) => lead.id), ["L-2201"]);
  assert.equal(Leads.searchLeads(leads, "").length, 3);
  assert.equal(Leads.searchLeads(leads, "nobody-matches-this").length, 0);

  // Filtering by status.
  assert.deepEqual(Leads.filterLeadsByStatus(leads, "Qualified").map((lead) => lead.id), ["L-2202"]);
  assert.deepEqual(Leads.filterLeadsByStatus(leads, "New").map((lead) => lead.id).sort(), ["L-2201", "L-2203"]);
  assert.equal(Leads.filterLeadsByStatus(leads, "all").length, 3);

  // Search and filter together, newest first.
  assert.deepEqual(Leads.queryLeads(leads, { query: "example", status: "New" }).map((lead) => lead.id), ["L-2203", "L-2201"]);
  assert.deepEqual(Leads.queryLeads(leads, { query: "", status: "" }).map((lead) => lead.id), ["L-2203", "L-2202", "L-2201"]);
});
