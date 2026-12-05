/*
 * Apex Industrial product catalogue - page wiring (browser only).
 *
 * Loads products from the local JSON file (R8), validates them (R7) and
 * renders the card grid (R3), search (R4), filters (R5) and detail view (R6).
 * The data is fetched by relative path only; no external APIs or services are
 * used. Serve the site from a local web server, because browsers block
 * fetch() for pages opened directly from the file system.
 */
(function () {
  "use strict";

  var Catalogue = window.ApexCatalogue;
  var DATA_URL = "data/products.json";

  var state = {
    products: [],
    currency: ""
  };

  var els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function showStatus(message, isError) {
    els.status.textContent = message;
    els.status.classList.toggle("catalogue-error", Boolean(isError));
  }

  function populateCategoryFilter(products) {
    Catalogue.getCategories(products).forEach(function (category) {
      var option = document.createElement("option");
      option.value = category;
      option.textContent = category;
      els.category.appendChild(option);
    });
  }

  function populateAvailabilityFilter() {
    Catalogue.AVAILABILITY_STATUSES.forEach(function (status) {
      var option = document.createElement("option");
      option.value = status;
      option.textContent = Catalogue.availabilityLabel(status);
      els.availability.appendChild(option);
    });
  }

  function renderList() {
    var results = Catalogue.queryCatalogue(state.products, {
      query: els.search.value,
      category: els.category.value,
      availability: els.availability.value
    });

    els.grid.innerHTML = results
      .map(function (product) {
        return Catalogue.renderProductCard(product, state.currency);
      })
      .join("");

    els.empty.hidden = results.length !== 0;
    els.count.textContent =
      "Showing " + results.length + " of " + state.products.length + " products";
  }

  function renderDetailFromHash() {
    var id = Catalogue.productIdFromHash(window.location.hash);
    var product = id ? Catalogue.findProductById(state.products, id) : null;

    if (!product) {
      els.detail.hidden = true;
      els.detailContent.innerHTML = "";
      if (id) {
        showStatus("Product \"" + id + "\" was not found.", true);
      }
      return;
    }

    els.detailContent.innerHTML = Catalogue.renderProductDetail(product, state.currency);
    els.detail.hidden = false;
    var heading = $("product-detail-heading");
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus();
    }
  }

  function bindEvents() {
    els.form.addEventListener("submit", function (event) {
      event.preventDefault();
      renderList();
    });
    els.search.addEventListener("input", renderList);
    els.category.addEventListener("change", renderList);
    els.availability.addEventListener("change", renderList);
    els.reset.addEventListener("click", function () {
      els.search.value = "";
      els.category.value = "";
      els.availability.value = "";
      renderList();
    });
    window.addEventListener("hashchange", renderDetailFromHash);
  }

  function reportInvalidData(errors) {
    showStatus(
      "The product data file contains invalid records, so the catalogue cannot be displayed.",
      true
    );
    els.errors.innerHTML = errors
      .map(function (error) {
        return "<li>" + Catalogue.escapeHtml(error.message) + "</li>";
      })
      .join("");
    els.errors.hidden = false;
  }

  function init() {
    els = {
      form: $("catalogue-controls"),
      search: $("catalogue-search"),
      category: $("category-filter"),
      availability: $("availability-filter"),
      reset: $("catalogue-reset"),
      grid: $("catalogue-grid"),
      count: $("catalogue-count"),
      empty: $("catalogue-empty"),
      status: $("catalogue-status"),
      errors: $("catalogue-errors"),
      detail: $("product-detail"),
      detailContent: $("product-detail-content")
    };

    populateAvailabilityFilter();

    fetch(DATA_URL)
      .then(function (response) {
        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }
        return response.json();
      })
      .then(function (data) {
        var result = Catalogue.validateCatalogue(data);
        if (!result.valid) {
          reportInvalidData(result.errors);
          return;
        }
        state.products = data.products;
        state.currency = data.currency;
        populateCategoryFilter(state.products);
        bindEvents();
        renderList();
        renderDetailFromHash();
      })
      .catch(function () {
        showStatus(
          "The product data could not be loaded. Please open this page through a local web server.",
          true
        );
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
