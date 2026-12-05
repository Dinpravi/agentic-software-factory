/*
 * Apex Industrial Leads & CRM module - core logic.
 *
 * Pure functions for validating enquiries, storing leads in a Storage-like
 * object (window.localStorage in the browser), updating lead status,
 * searching, filtering and rendering leads. No DOM access and no network
 * access here, so the same code runs in the browser (as window.ApexLeads)
 * and in Node.js tests (via require).
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ApexLeads = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** localStorage key under which all enquiries/leads are saved (R6). */
  var STORAGE_KEY = "apexIndustrial.leads";

  /** Allowed lead statuses, in workflow order (R8). */
  var LEAD_STATUSES = ["New", "Contacted", "Qualified", "Closed"];
  var DEFAULT_STATUS = "New";

  /** Options offered for the "enquiry type" field (R2). */
  var ENQUIRY_TYPES = [
    "Product information",
    "Request a quote",
    "Technical support",
    "Service and maintenance",
    "Other"
  ];

  /** Enquiry form fields and their labels (R2). All are required (R3). */
  var FIELDS = [
    { name: "fullName", label: "Full name" },
    { name: "email", label: "Email address" },
    { name: "phone", label: "Phone number" },
    { name: "company", label: "Company name" },
    { name: "enquiryType", label: "Enquiry type" },
    { name: "message", label: "Message" }
  ];
  var FIELD_NAMES = FIELDS.map(function (field) {
    return field.name;
  });
  var REQUIRED_FIELDS = FIELD_NAMES.slice();

  var MAX_LENGTHS = {
    fullName: 100,
    email: 254,
    phone: 30,
    company: 150,
    message: 5000
  };
  var MIN_MESSAGE_LENGTH = 10;

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function toText(value) {
    return value === undefined || value === null ? "" : String(value);
  }

  function fieldLabel(name) {
    for (var i = 0; i < FIELDS.length; i++) {
      if (FIELDS[i].name === name) {
        return FIELDS[i].label;
      }
    }
    return name;
  }

  /** Email format check (R4): local@domain.tld without spaces. */
  function isValidEmail(value) {
    var email = toText(value).trim();
    if (email.length === 0 || email.length > MAX_LENGTHS.email) {
      return false;
    }
    return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[A-Za-z]{2,}$/.test(email);
  }

  /**
   * Phone number check (R4): may contain digits, spaces, "+", "-", ".", and
   * parentheses; "+" only at the start; must contain 7 to 15 digits.
   */
  function isValidPhone(value) {
    var phone = toText(value).trim();
    if (!/^\+?[0-9\s().-]+$/.test(phone)) {
      return false;
    }
    var digits = phone.replace(/\D/g, "");
    return digits.length >= 7 && digits.length <= 15;
  }

  function isValidStatus(status) {
    return LEAD_STATUSES.indexOf(status) !== -1;
  }

  /** Trims every form value and keeps only known fields. */
  function normalizeEnquiry(values) {
    var source = isPlainObject(values) ? values : {};
    var result = {};
    FIELD_NAMES.forEach(function (name) {
      result[name] = toText(source[name]).trim();
    });
    return result;
  }

  /**
   * Validates enquiry form values (R3, R4, R5).
   * @returns {{ valid: boolean, errors: Object<string, string>, values: Object }}
   *   errors maps each invalid field name to a clear, user-facing message.
   */
  function validateEnquiry(values) {
    var data = normalizeEnquiry(values);
    var errors = {};

    REQUIRED_FIELDS.forEach(function (name) {
      if (data[name] === "") {
        errors[name] = name === "enquiryType"
          ? "Please select an enquiry type."
          : "Please enter your " + fieldLabel(name).toLowerCase() + ".";
      }
    });

    if (!errors.email && !isValidEmail(data.email)) {
      errors.email = "Please enter a valid email address, for example name@example.com.";
    }

    if (!errors.phone && !isValidPhone(data.phone)) {
      errors.phone =
        "Please enter a valid phone number using 7 to 15 digits (spaces, +, -, and brackets are allowed).";
    }

    if (!errors.enquiryType && ENQUIRY_TYPES.indexOf(data.enquiryType) === -1) {
      errors.enquiryType = "Please select one of the listed enquiry types.";
    }

    if (!errors.message && data.message.length < MIN_MESSAGE_LENGTH) {
      errors.message = "Please enter a message of at least " + MIN_MESSAGE_LENGTH + " characters.";
    }

    Object.keys(MAX_LENGTHS).forEach(function (name) {
      if (!errors[name] && data[name].length > MAX_LENGTHS[name]) {
        errors[name] = fieldLabel(name) + " must be " + MAX_LENGTHS[name] + " characters or fewer.";
      }
    });

    return { valid: Object.keys(errors).length === 0, errors: errors, values: data };
  }

  function generateId() {
    return "L-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }

  /** Builds a lead record from already validated values. */
  function createLead(values, options) {
    var opts = options || {};
    var data = normalizeEnquiry(values);
    var now = opts.now instanceof Date ? opts.now : new Date();
    return {
      id: opts.id || generateId(),
      fullName: data.fullName,
      email: data.email,
      phone: data.phone,
      company: data.company,
      enquiryType: data.enquiryType,
      message: data.message,
      status: DEFAULT_STATUS,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    };
  }

  function isValidStoredLead(lead) {
    return isPlainObject(lead) && typeof lead.id === "string" && lead.id.length > 0;
  }

  /** Shallow copy of a stored lead with display-safe field values. */
  function normalizeStoredLead(lead) {
    var copy = {};
    Object.keys(lead).forEach(function (key) {
      copy[key] = lead[key];
    });
    FIELD_NAMES.forEach(function (name) {
      copy[name] = toText(copy[name]);
    });
    if (!isValidStatus(copy.status)) {
      copy.status = DEFAULT_STATUS;
    }
    return copy;
  }

  /**
   * Reasons why stored lead data cannot safely be used for a write.
   * "unavailable": no usable Storage object; "read-failed": getItem threw;
   * "invalid-json": the stored text is not JSON; "not-array": the JSON is
   * not a list; "malformed-record": at least one stored lead is malformed.
   */
  var STORAGE_PROBLEMS = ["unavailable", "read-failed", "invalid-json", "not-array", "malformed-record"];

  /**
   * Reads the stored leads exactly as saved, distinguishing genuinely empty
   * storage from unreadable or corrupted storage. Never modifies storage.
   * @returns {{ ok: boolean, empty: boolean, records: Array, problem: string|null }}
   *   ok is true only when the data can safely be used for writes. records
   *   holds the parsed records (unmodified) when the value is a JSON array.
   */
  function readStoredLeads(storage) {
    if (!storage || typeof storage.getItem !== "function") {
      return { ok: false, empty: false, records: [], problem: "unavailable" };
    }
    var raw;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch (e) {
      return { ok: false, empty: false, records: [], problem: "read-failed" };
    }
    // Missing data (never saved) is an empty list (R3).
    if (raw === null || raw === undefined || toText(raw).trim() === "") {
      return { ok: true, empty: true, records: [], problem: null };
    }
    var parsed;
    try {
      parsed = JSON.parse(toText(raw));
    } catch (e) {
      return { ok: false, empty: false, records: [], problem: "invalid-json" };
    }
    if (!Array.isArray(parsed)) {
      return { ok: false, empty: false, records: [], problem: "not-array" };
    }
    for (var i = 0; i < parsed.length; i++) {
      if (!isValidStoredLead(parsed[i])) {
        return { ok: false, empty: false, records: parsed, problem: "malformed-record" };
      }
    }
    return { ok: true, empty: parsed.length === 0, records: parsed, problem: null };
  }

  /**
   * Describes the state of lead storage for the user interface without
   * exposing technical details.
   * @returns {{ ok: boolean, empty: boolean, problem: string|null, message: string|null }}
   */
  function inspectLeadStorage(storage) {
    var state = readStoredLeads(storage);
    return {
      ok: state.ok,
      empty: state.ok && state.empty,
      problem: state.problem,
      message: state.ok ? null : storageProblemMessage(state.problem)
    };
  }

  /** User-facing explanation for a storage problem (no technical details). */
  function storageProblemMessage(problem) {
    if (problem === "unavailable" || problem === "read-failed") {
      return "Browser storage could not be read, so no changes were saved. " +
        "Please check that browser storage is enabled and try again.";
    }
    if (problem === "write-failed") {
      return "Your change could not be saved in this browser. " +
        "Please check that browser storage is enabled and has free space, then try again.";
    }
    return "The enquiries already saved in this browser appear to be damaged or unreadable, " +
      "so no changes were saved to avoid losing existing data. Please contact your site administrator.";
  }

  /**
   * Loads all leads from storage for display (R6). Missing or unreadable
   * data yields an empty list instead of an error and malformed records are
   * skipped for display only; storage itself is never changed here. Use
   * inspectLeadStorage to find out whether stored data is unreadable.
   * Unknown statuses fall back to "New".
   */
  function loadLeads(storage) {
    var state = readStoredLeads(storage);
    return state.records.filter(isValidStoredLead).map(normalizeStoredLead);
  }

  /** Saves the full list of leads to storage (R6). Returns true on success. */
  function saveLeads(storage, leads) {
    if (!storage || typeof storage.setItem !== "function") {
      return false;
    }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(leads));
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Validates an enquiry and, if valid, stores it as a new lead (R3-R6).
   * Existing stored data is never overwritten when it cannot be read, is
   * corrupted, is not a list, or contains malformed records; in
   * that case a storage failure is returned and storage is left unchanged.
   * @returns {{ ok: boolean, errors: Object<string,string>, lead: Object|null,
   *   storageError?: boolean, storageProblem?: string, message?: string }}
   */
  function submitEnquiry(storage, values, options) {
    var result = validateEnquiry(values);
    if (!result.valid) {
      return { ok: false, errors: result.errors, lead: null };
    }
    var state = readStoredLeads(storage);
    if (!state.ok) {
      return storageFailure({ ok: false, errors: {}, lead: null }, state.problem);
    }
    var lead = createLead(result.values, options);
    var records = state.records.slice();
    records.push(lead);
    if (!saveLeads(storage, records)) {
      return storageFailure({ ok: false, errors: {}, lead: null }, "write-failed");
    }
    return { ok: true, errors: {}, lead: lead };
  }

  function storageFailure(result, problem) {
    result.storageError = true;
    result.storageProblem = problem;
    result.message = storageProblemMessage(problem);
    return result;
  }

  /**
   * Updates a lead's status and persists the change (R8). Refuses to modify
   * storage whose existing data is unreadable, corrupted or malformed; all
   * other stored leads are written back unchanged.
   * @returns {{ ok: boolean, error: string|null, lead: Object|null,
   *   storageError?: boolean, storageProblem?: string }}
   */
  function updateLeadStatus(storage, id, status, options) {
    if (!isValidStatus(status)) {
      return {
        ok: false,
        error: "Invalid status \"" + toText(status) + "\"; allowed values are: " + LEAD_STATUSES.join(", ") + ".",
        lead: null
      };
    }
    var state = readStoredLeads(storage);
    if (!state.ok) {
      var failure = storageFailure({ ok: false, error: null, lead: null }, state.problem);
      failure.error = failure.message;
      delete failure.message;
      return failure;
    }
    var index = -1;
    for (var i = 0; i < state.records.length; i++) {
      if (state.records[i].id === id) {
        index = i;
        break;
      }
    }
    if (index === -1) {
      return { ok: false, error: "Lead \"" + toText(id) + "\" was not found.", lead: null };
    }
    var now = options && options.now instanceof Date ? options.now : new Date();
    var records = state.records.slice();
    var updated = {};
    Object.keys(records[index]).forEach(function (key) {
      updated[key] = records[index][key];
    });
    updated.status = status;
    updated.updatedAt = now.toISOString();
    records[index] = updated;
    if (!saveLeads(storage, records)) {
      return {
        ok: false,
        error: "The status change could not be saved in this browser. Please check that browser storage is enabled and try again.",
        lead: null,
        storageError: true,
        storageProblem: "write-failed"
      };
    }
    return { ok: true, error: null, lead: normalizeStoredLead(updated) };
  }

  function findLeadById(leads, id) {
    for (var i = 0; i < leads.length; i++) {
      if (leads[i].id === id) {
        return leads[i];
      }
    }
    return null;
  }

  /**
   * Searches leads by customer name, email and company name (R9).
   * Case-insensitive; every word of the query must appear in at least one of
   * those fields. An empty query returns all leads.
   */
  function searchLeads(leads, query) {
    var terms = toText(query)
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (terms.length === 0) {
      return leads.slice();
    }
    return leads.filter(function (lead) {
      var haystack = [lead.fullName, lead.email, lead.company].join(" \n ").toLowerCase();
      return terms.every(function (term) {
        return haystack.indexOf(term) !== -1;
      });
    });
  }

  /** Filters leads by status (R10). Empty or "all" means no restriction. */
  function filterLeadsByStatus(leads, status) {
    if (!status || status === "all") {
      return leads.slice();
    }
    return leads.filter(function (lead) {
      return lead.status === status;
    });
  }

  /** Newest first. */
  function sortLeads(leads) {
    return leads.slice().sort(function (a, b) {
      return toText(b.createdAt).localeCompare(toText(a.createdAt));
    });
  }

  /** Applies search and status filter together, newest first. */
  function queryLeads(leads, options) {
    var opts = options || {};
    return sortLeads(filterLeadsByStatus(searchLeads(leads, opts.query), opts.status));
  }

  /** Number of leads per status, for the dashboard summary. */
  function countByStatus(leads) {
    var counts = {};
    LEAD_STATUSES.forEach(function (status) {
      counts[status] = 0;
    });
    leads.forEach(function (lead) {
      if (Object.prototype.hasOwnProperty.call(counts, lead.status)) {
        counts[lead.status] += 1;
      }
    });
    return counts;
  }

  function escapeHtml(value) {
    return toText(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatDate(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) {
      return toText(iso);
    }
    return date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }

  function statusClass(status) {
    return "lead-status-" + toText(status).toLowerCase();
  }

  /**
   * Renders one lead as a dashboard card (R7, R8, R11): summary fields, a
   * status selector and the full enquiry details including the original
   * message.
   */
  function renderLeadCard(lead) {
    var id = escapeHtml(lead.id);
    var name = escapeHtml(lead.fullName);
    var selectId = "status-" + id;
    var options = LEAD_STATUSES.map(function (status) {
      return (
        '<option value="' + escapeHtml(status) + '"' + (lead.status === status ? " selected" : "") + ">" +
          escapeHtml(status) +
        "</option>"
      );
    }).join("");

    return (
      '<li class="lead-card" data-lead-id="' + id + '">' +
        "<article>" +
          '<div class="lead-card-header">' +
            '<h3 class="lead-name">' + name + "</h3>" +
            '<span class="lead-status-badge ' + escapeHtml(statusClass(lead.status)) + '">' + escapeHtml(lead.status) + "</span>" +
          "</div>" +
          '<dl class="product-meta lead-meta">' +
            '<div><dt>Email</dt><dd class="lead-email"><a href="mailto:' + escapeHtml(lead.email) + '">' + escapeHtml(lead.email) + "</a></dd></div>" +
            '<div><dt>Company</dt><dd class="lead-company">' + escapeHtml(lead.company) + "</dd></div>" +
            '<div><dt>Enquiry type</dt><dd class="lead-type">' + escapeHtml(lead.enquiryType) + "</dd></div>" +
            '<div><dt>Submitted</dt><dd class="lead-date"><time datetime="' + escapeHtml(lead.createdAt) + '">' + escapeHtml(formatDate(lead.createdAt)) + "</time></dd></div>" +
          "</dl>" +
          '<div class="control lead-status-control">' +
            '<label for="' + selectId + '">Lead status<span class="visually-hidden"> for ' + name + "</span></label>" +
            '<select id="' + selectId + '" class="lead-status-select" data-lead-id="' + id + '">' + options + "</select>" +
          "</div>" +
          '<details class="lead-details">' +
            "<summary>View enquiry details<span class=\"visually-hidden\"> for " + name + "</span></summary>" +
            '<dl class="product-meta lead-detail-meta">' +
              '<div><dt>Lead ID</dt><dd class="lead-id">' + id + "</dd></div>" +
              '<div><dt>Full name</dt><dd class="lead-detail-name">' + name + "</dd></div>" +
              '<div><dt>Email</dt><dd class="lead-detail-email">' + escapeHtml(lead.email) + "</dd></div>" +
              '<div><dt>Phone</dt><dd class="lead-phone"><a href="tel:' + escapeHtml(toText(lead.phone).replace(/[^0-9+]/g, "")) + '">' + escapeHtml(lead.phone) + "</a></dd></div>" +
              '<div><dt>Company</dt><dd class="lead-detail-company">' + escapeHtml(lead.company) + "</dd></div>" +
              '<div><dt>Enquiry type</dt><dd class="lead-detail-type">' + escapeHtml(lead.enquiryType) + "</dd></div>" +
              '<div><dt>Status</dt><dd class="lead-detail-status">' + escapeHtml(lead.status) + "</dd></div>" +
              '<div><dt>Submitted</dt><dd class="lead-detail-date">' + escapeHtml(formatDate(lead.createdAt)) + "</dd></div>" +
            "</dl>" +
            '<h4 class="lead-message-heading">Original message</h4>' +
            '<p class="lead-message">' + escapeHtml(lead.message) + "</p>" +
          "</details>" +
        "</article>" +
      "</li>"
    );
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    LEAD_STATUSES: LEAD_STATUSES,
    DEFAULT_STATUS: DEFAULT_STATUS,
    ENQUIRY_TYPES: ENQUIRY_TYPES,
    FIELDS: FIELDS,
    FIELD_NAMES: FIELD_NAMES,
    REQUIRED_FIELDS: REQUIRED_FIELDS,
    MIN_MESSAGE_LENGTH: MIN_MESSAGE_LENGTH,
    fieldLabel: fieldLabel,
    isValidEmail: isValidEmail,
    isValidPhone: isValidPhone,
    isValidStatus: isValidStatus,
    normalizeEnquiry: normalizeEnquiry,
    validateEnquiry: validateEnquiry,
    createLead: createLead,
    STORAGE_PROBLEMS: STORAGE_PROBLEMS,
    readStoredLeads: readStoredLeads,
    inspectLeadStorage: inspectLeadStorage,
    storageProblemMessage: storageProblemMessage,
    loadLeads: loadLeads,
    saveLeads: saveLeads,
    submitEnquiry: submitEnquiry,
    updateLeadStatus: updateLeadStatus,
    findLeadById: findLeadById,
    searchLeads: searchLeads,
    filterLeadsByStatus: filterLeadsByStatus,
    sortLeads: sortLeads,
    queryLeads: queryLeads,
    countByStatus: countByStatus,
    escapeHtml: escapeHtml,
    formatDate: formatDate,
    renderLeadCard: renderLeadCard
  };
});
