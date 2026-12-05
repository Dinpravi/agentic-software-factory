/*
 * Apex Industrial leads dashboard - page wiring (browser only).
 *
 * Reads all enquiries from localStorage via ApexLeads and renders them (R7),
 * lets the user update each lead's status (R8), search by name, email or
 * company (R9), filter by status (R10) and read full enquiry details
 * including the original message (R11). No network requests are made.
 */
(function () {
  "use strict";

  var Leads = window.ApexLeads;
  var state = { leads: [] };
  var els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function getStorage() {
    try {
      return window.localStorage;
    } catch (e) {
      return null;
    }
  }

  function showStatus(message, isError) {
    els.status.textContent = message;
    els.status.classList.toggle("catalogue-error", Boolean(isError));
  }

  function populateStatusFilter() {
    Leads.LEAD_STATUSES.forEach(function (status) {
      var option = document.createElement("option");
      option.value = status;
      option.textContent = status;
      els.statusFilter.appendChild(option);
    });
  }

  function renderSummary() {
    var counts = Leads.countByStatus(state.leads);
    els.summary.innerHTML =
      '<div class="leads-summary-item"><dt>Total</dt><dd>' + state.leads.length + "</dd></div>" +
      Leads.LEAD_STATUSES.map(function (status) {
        return (
          '<div class="leads-summary-item"><dt>' + Leads.escapeHtml(status) + "</dt><dd>" +
            counts[status] +
          "</dd></div>"
        );
      }).join("");
  }

  function openDetailIds() {
    var open = {};
    var details = els.list.querySelectorAll(".lead-card details[open]");
    Array.prototype.forEach.call(details, function (detail) {
      var card = detail.closest(".lead-card");
      if (card) {
        open[card.getAttribute("data-lead-id")] = true;
      }
    });
    return open;
  }

  function renderList() {
    var keepOpen = openDetailIds();
    var results = Leads.queryLeads(state.leads, {
      query: els.search.value,
      status: els.statusFilter.value
    });

    els.list.innerHTML = results.map(Leads.renderLeadCard).join("");

    Array.prototype.forEach.call(els.list.querySelectorAll(".lead-card"), function (card) {
      if (keepOpen[card.getAttribute("data-lead-id")]) {
        var details = card.querySelector("details");
        if (details) {
          details.open = true;
        }
      }
    });

    var hasLeads = state.leads.length > 0;
    els.none.hidden = hasLeads;
    els.empty.hidden = !hasLeads || results.length !== 0;
    els.count.textContent = hasLeads
      ? "Showing " + results.length + " of " + state.leads.length + " leads"
      : "";
    renderSummary();
  }

  function reload() {
    state.leads = Leads.loadLeads(getStorage());
    renderList();
    var storage = getStorage();
    // Warn when saved data is unreadable or damaged instead of silently
    // presenting it as "no enquiries" (storage is left untouched).
    var health = Leads.inspectLeadStorage(storage);
    if (storage && !health.ok) {
      els.none.hidden = true;
      showStatus(health.message, true);
    }
  }

  function onStatusChange(event) {
    var select = event.target;
    if (!select.classList || !select.classList.contains("lead-status-select")) {
      return;
    }
    var id = select.getAttribute("data-lead-id");
    var result = Leads.updateLeadStatus(getStorage(), id, select.value);
    if (!result.ok) {
      // Plain-language feedback only; the selector is reset by reload (R15, R16).
      reload();
      showStatus(result.error || "The status change could not be saved.", true);
      return;
    }
    showStatus("Status of " + result.lead.fullName + " updated to " + result.lead.status + ".", false);
    reload();
    var again = $("status-" + id);
    if (again) {
      again.focus();
    }
  }

  function bindEvents() {
    els.form.addEventListener("submit", function (event) {
      event.preventDefault();
      renderList();
    });
    els.search.addEventListener("input", renderList);
    els.statusFilter.addEventListener("change", renderList);
    els.reset.addEventListener("click", function () {
      els.search.value = "";
      els.statusFilter.value = "";
      renderList();
    });
    els.list.addEventListener("change", onStatusChange);
    // Keep the dashboard in sync when an enquiry is submitted in another tab.
    window.addEventListener("storage", function (event) {
      if (event.key === null || event.key === Leads.STORAGE_KEY) {
        reload();
      }
    });
  }

  function init() {
    els = {
      form: $("leads-controls"),
      search: $("leads-search"),
      statusFilter: $("status-filter"),
      reset: $("leads-reset"),
      list: $("leads-list"),
      count: $("leads-count"),
      empty: $("leads-empty"),
      none: $("leads-none"),
      status: $("leads-status"),
      summary: $("leads-summary")
    };

    populateStatusFilter();
    bindEvents();
    if (!getStorage()) {
      showStatus("Browser storage is not available, so leads cannot be displayed.", true);
    }
    reload();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
