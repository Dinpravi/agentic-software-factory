/*
 * Apex Industrial customer enquiry page - page wiring (browser only).
 *
 * Validates the enquiry form on the client (R3, R4), shows clear error
 * messages and success feedback (R5), and saves valid enquiries to
 * localStorage via ApexLeads (R6). No network requests are made.
 */
(function () {
  "use strict";

  var Leads = window.ApexLeads;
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

  function populateEnquiryTypes() {
    Leads.ENQUIRY_TYPES.forEach(function (type) {
      var option = document.createElement("option");
      option.value = type;
      option.textContent = type;
      els.enquiryType.appendChild(option);
    });
  }

  function readValues() {
    var values = {};
    Leads.FIELD_NAMES.forEach(function (name) {
      values[name] = els.form.elements[name].value;
    });
    return values;
  }

  function setFieldError(name, message) {
    var input = els.form.elements[name];
    var error = $(name + "-error");
    if (message) {
      input.setAttribute("aria-invalid", "true");
      error.textContent = message;
      error.hidden = false;
    } else {
      input.removeAttribute("aria-invalid");
      error.textContent = "";
      error.hidden = true;
    }
  }

  function showFieldErrors(errors) {
    Leads.FIELD_NAMES.forEach(function (name) {
      setFieldError(name, errors[name] || "");
    });
  }

  function showErrorSummary(errors) {
    var names = Leads.FIELD_NAMES.filter(function (name) {
      return errors[name];
    });
    els.summary.innerHTML =
      "<p><strong>Your enquiry was not sent. Please correct the following " +
      (names.length === 1 ? "field" : names.length + " fields") +
      ":</strong></p><ul>" +
      names
        .map(function (name) {
          return (
            '<li><a href="#' + name + '">' + Leads.escapeHtml(Leads.fieldLabel(name)) + "</a>: " +
            Leads.escapeHtml(errors[name]) + "</li>"
          );
        })
        .join("") +
      "</ul>";
    els.summary.hidden = false;
    els.summary.focus();
  }

  function hideMessages() {
    els.summary.hidden = true;
    els.summary.innerHTML = "";
    els.success.hidden = true;
    els.success.textContent = "";
  }

  /** Shows a plain-language storage error; never technical details (R14, R16). */
  function showStorageError(result) {
    var detail = result && typeof result.message === "string" && result.message
      ? result.message
      : "Please check that browser storage is enabled and try again.";
    els.summary.innerHTML =
      "<p><strong>Your enquiry could not be saved in this browser.</strong> " +
      Leads.escapeHtml(detail) + "</p>";
    els.summary.hidden = false;
    els.summary.focus();
  }

  function showSuccess(lead) {
    els.success.textContent =
      "Thank you, " + lead.fullName + ". Your enquiry has been received (reference " + lead.id +
      "). Our team will contact you at " + lead.email + ".";
    els.success.hidden = false;
    els.success.focus();
  }

  function onSubmit(event) {
    event.preventDefault();
    hideMessages();

    var result = Leads.submitEnquiry(getStorage(), readValues());
    if (result.storageError) {
      showFieldErrors({});
      showStorageError(result);
      return;
    }
    if (!result.ok) {
      showFieldErrors(result.errors);
      showErrorSummary(result.errors);
      return;
    }

    showFieldErrors({});
    els.form.reset();
    showSuccess(result.lead);
  }

  /** Re-validates a single field after the user leaves it, once it has an error. */
  function onBlur(event) {
    var name = event.target && event.target.name;
    if (!name || Leads.FIELD_NAMES.indexOf(name) === -1) {
      return;
    }
    if (event.target.getAttribute("aria-invalid") !== "true") {
      return;
    }
    var result = Leads.validateEnquiry(readValues());
    setFieldError(name, result.errors[name] || "");
  }

  function init() {
    els = {
      form: $("enquiry-form"),
      enquiryType: $("enquiryType"),
      summary: $("enquiry-error-summary"),
      success: $("enquiry-success")
    };
    populateEnquiryTypes();
    els.form.addEventListener("submit", onSubmit);
    els.form.addEventListener("focusout", onBlur);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
