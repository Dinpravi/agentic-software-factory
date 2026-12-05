/*
 * Apex Industrial product catalogue - core logic.
 *
 * Pure functions for validating, searching, filtering and rendering products.
 * No DOM access and no network access here, so the same code runs in the
 * browser (as window.ApexCatalogue) and in Node.js tests (via require).
 * Product data lives only in the local JSON file data/products.json (R8).
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ApexCatalogue = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** Allowed availability statuses and their display labels (R2, R5, R7). */
  var AVAILABILITY_LABELS = {
    in_stock: "In Stock",
    low_stock: "Low Stock",
    out_of_stock: "Out of Stock",
    made_to_order: "Made to Order"
  };
  var AVAILABILITY_STATUSES = Object.keys(AVAILABILITY_LABELS);

  /** Fields every product record must have (R2). */
  var REQUIRED_FIELDS = [
    "id",
    "sku",
    "name",
    "category",
    "description",
    "price",
    "availability",
    "specifications"
  ];
  var TEXT_FIELDS = ["id", "sku", "name", "category", "description"];

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function isMissing(value) {
    return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
  }

  /** A valid price is a finite number greater than zero with at most two decimals. */
  function isValidPrice(price) {
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
      return false;
    }
    var cents = price * 100;
    return Math.abs(cents - Math.round(cents)) < 1e-6;
  }

  function isValidAvailability(status) {
    return typeof status === "string" && AVAILABILITY_STATUSES.indexOf(status) !== -1;
  }

  /**
   * Validates a list of product records (R7).
   * Detects missing required fields, wrongly typed fields, duplicate product IDs,
   * duplicate SKUs (case-insensitive), invalid prices, invalid availability
   * statuses and empty/invalid technical specifications.
   *
   * @returns {{ valid: boolean, errors: Array<{index: number|null, id: string|null, field: string|null, message: string}> }}
   */
  function validateProducts(products) {
    var errors = [];

    function report(index, id, field, message) {
      errors.push({ index: index, id: id, field: field, message: message });
    }

    if (!Array.isArray(products)) {
      report(null, null, null, "Product data must be a list of products.");
      return { valid: false, errors: errors };
    }

    var seenIds = Object.create(null);
    var seenSkus = Object.create(null);

    products.forEach(function (product, index) {
      if (!isPlainObject(product)) {
        report(index, null, null, "Product record #" + (index + 1) + " is not an object.");
        return;
      }

      var id = isNonEmptyString(product.id) ? product.id : null;
      var label = id ? "Product " + id : "Product record #" + (index + 1);

      REQUIRED_FIELDS.forEach(function (field) {
        if (isMissing(product[field])) {
          report(index, id, field, label + " is missing required field \"" + field + "\".");
        }
      });

      TEXT_FIELDS.forEach(function (field) {
        if (!isMissing(product[field]) && typeof product[field] !== "string") {
          report(index, id, field, label + " has a non-text value for \"" + field + "\".");
        }
      });

      if (!isMissing(product.price) && !isValidPrice(product.price)) {
        report(
          index,
          id,
          "price",
          label + " has an invalid price (" + JSON.stringify(product.price) +
            "); it must be a number greater than 0 with at most two decimals."
        );
      }

      if (!isMissing(product.availability) && !isValidAvailability(product.availability)) {
        report(
          index,
          id,
          "availability",
          label + " has an invalid availability status (" + JSON.stringify(product.availability) +
            "); allowed values are: " + AVAILABILITY_STATUSES.join(", ") + "."
        );
      }

      if (!isMissing(product.specifications)) {
        var specs = product.specifications;
        if (!isPlainObject(specs) || Object.keys(specs).length === 0) {
          report(index, id, "specifications", label + " must have at least one technical specification.");
        } else {
          Object.keys(specs).forEach(function (key) {
            if (!isNonEmptyString(key) || !isNonEmptyString(specs[key])) {
              report(
                index,
                id,
                "specifications",
                label + " has an empty or invalid technical specification \"" + key + "\"."
              );
            }
          });
        }
      }

      if (id) {
        if (seenIds[id] !== undefined) {
          report(index, id, "id", label + " has a duplicate product ID (also used by record #" + (seenIds[id] + 1) + ").");
        } else {
          seenIds[id] = index;
        }
      }

      if (isNonEmptyString(product.sku)) {
        var skuKey = product.sku.trim().toUpperCase();
        if (seenSkus[skuKey] !== undefined) {
          report(
            index,
            id,
            "sku",
            label + " has a duplicate SKU \"" + product.sku + "\" (also used by record #" + (seenSkus[skuKey] + 1) + ")."
          );
        } else {
          seenSkus[skuKey] = index;
        }
      }
    });

    return { valid: errors.length === 0, errors: errors };
  }

  /**
   * Validates the whole catalogue file ({ currency, products }).
   */
  function validateCatalogue(data) {
    if (!isPlainObject(data)) {
      return {
        valid: false,
        errors: [{ index: null, id: null, field: null, message: "Catalogue data must be an object." }]
      };
    }
    var result = validateProducts(data.products);
    var errors = result.errors.slice();
    if (typeof data.currency !== "string" || !/^[A-Z]{3}$/.test(data.currency)) {
      errors.unshift({
        index: null,
        id: null,
        field: "currency",
        message: "Catalogue currency must be a three-letter currency code."
      });
    }
    return { valid: errors.length === 0, errors: errors };
  }

  /**
   * Searches products by name, SKU and description (R4).
   * Case-insensitive; every word of the query must appear in at least one of
   * those fields. An empty query returns all products.
   */
  function searchProducts(products, query) {
    var terms = String(query == null ? "" : query)
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (terms.length === 0) {
      return products.slice();
    }
    return products.filter(function (product) {
      var haystack = [product.name, product.sku, product.description].join(" \n ").toLowerCase();
      return terms.every(function (term) {
        return haystack.indexOf(term) !== -1;
      });
    });
  }

  /**
   * Filters products by category and availability (R5).
   * An empty value (or "all") for either filter means "no restriction".
   */
  function filterProducts(products, filters) {
    var category = filters && filters.category ? filters.category : "";
    var availability = filters && filters.availability ? filters.availability : "";
    return products.filter(function (product) {
      var categoryOk = !category || category === "all" || product.category === category;
      var availabilityOk = !availability || availability === "all" || product.availability === availability;
      return categoryOk && availabilityOk;
    });
  }

  /** Applies search and filters together. */
  function queryCatalogue(products, options) {
    var opts = options || {};
    return filterProducts(searchProducts(products, opts.query), opts);
  }

  /** Sorted list of unique categories present in the data. */
  function getCategories(products) {
    var seen = Object.create(null);
    var categories = [];
    products.forEach(function (product) {
      if (isNonEmptyString(product.category) && !seen[product.category]) {
        seen[product.category] = true;
        categories.push(product.category);
      }
    });
    return categories.sort(function (a, b) {
      return a.localeCompare(b);
    });
  }

  function findProductById(products, id) {
    for (var i = 0; i < products.length; i++) {
      if (products[i].id === id) {
        return products[i];
      }
    }
    return null;
  }

  function availabilityLabel(status) {
    return Object.prototype.hasOwnProperty.call(AVAILABILITY_LABELS, status) ? AVAILABILITY_LABELS[status] : String(status);
  }

  function formatPrice(price, currency) {
    var amount = Number(price).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return (currency ? currency + " " : "") + amount;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /** URL hash used to open a product's detail view. */
  function detailHash(productId) {
    return "#product=" + encodeURIComponent(productId);
  }

  /** Reads a product ID from a detail hash, or returns null. */
  function productIdFromHash(hash) {
    var match = /^#product=(.+)$/.exec(String(hash || ""));
    if (!match) {
      return null;
    }
    try {
      return decodeURIComponent(match[1]);
    } catch (e) {
      return null;
    }
  }

  /**
   * Renders a product card for the catalogue grid (R3).
   * Shows name, SKU, category, availability, description and price (AC2).
   */
  function renderProductCard(product, currency) {
    var name = escapeHtml(product.name);
    return (
      '<li class="product-card catalogue-card" data-product-id="' + escapeHtml(product.id) + '">' +
        "<article>" +
          '<div class="product-body">' +
            '<h3 class="product-name">' + name + "</h3>" +
            '<dl class="product-meta">' +
              '<div><dt>SKU</dt><dd class="product-sku">' + escapeHtml(product.sku) + "</dd></div>" +
              '<div><dt>Category</dt><dd class="product-category">' + escapeHtml(product.category) + "</dd></div>" +
              '<div><dt>Availability</dt><dd class="product-availability availability-' + escapeHtml(product.availability) + '">' +
                escapeHtml(availabilityLabel(product.availability)) +
              "</dd></div>" +
            "</dl>" +
            '<p class="product-description">' + escapeHtml(product.description) + "</p>" +
            '<p class="product-price">' + escapeHtml(formatPrice(product.price, currency)) + "</p>" +
            '<a class="btn btn-secondary" href="' + escapeHtml(detailHash(product.id)) + '">' +
              'View details<span class="visually-hidden"> for ' + name + "</span>" +
            "</a>" +
          "</div>" +
        "</article>" +
      "</li>"
    );
  }

  /**
   * Renders the product detail view with complete product information and
   * all technical specifications (R6, AC5).
   */
  function renderProductDetail(product, currency) {
    var specs = product.specifications || {};
    var specRows = Object.keys(specs)
      .map(function (key) {
        return (
          "<tr>" +
            '<th scope="row">' + escapeHtml(key) + "</th>" +
            "<td>" + escapeHtml(specs[key]) + "</td>" +
          "</tr>"
        );
      })
      .join("");

    return (
      '<article class="product-detail-card" data-product-id="' + escapeHtml(product.id) + '">' +
        '<h2 id="product-detail-heading" class="section-title">' + escapeHtml(product.name) + "</h2>" +
        '<p class="product-description">' + escapeHtml(product.description) + "</p>" +
        '<dl class="product-meta product-detail-meta">' +
          '<div><dt>Product ID</dt><dd class="product-id">' + escapeHtml(product.id) + "</dd></div>" +
          '<div><dt>SKU</dt><dd class="product-sku">' + escapeHtml(product.sku) + "</dd></div>" +
          '<div><dt>Category</dt><dd class="product-category">' + escapeHtml(product.category) + "</dd></div>" +
          '<div><dt>Availability</dt><dd class="product-availability availability-' + escapeHtml(product.availability) + '">' +
            escapeHtml(availabilityLabel(product.availability)) +
          "</dd></div>" +
          '<div><dt>Price</dt><dd class="product-price">' + escapeHtml(formatPrice(product.price, currency)) + "</dd></div>" +
        "</dl>" +
        '<h3 id="product-specs-heading">Technical specifications</h3>' +
        '<table class="spec-table" aria-labelledby="product-specs-heading">' +
          "<tbody>" + specRows + "</tbody>" +
        "</table>" +
        '<p><a class="btn btn-primary" href="#catalogue">Back to catalogue</a></p>' +
      "</article>"
    );
  }

  return {
    AVAILABILITY_LABELS: AVAILABILITY_LABELS,
    AVAILABILITY_STATUSES: AVAILABILITY_STATUSES,
    REQUIRED_FIELDS: REQUIRED_FIELDS,
    validateProducts: validateProducts,
    validateCatalogue: validateCatalogue,
    isValidPrice: isValidPrice,
    isValidAvailability: isValidAvailability,
    searchProducts: searchProducts,
    filterProducts: filterProducts,
    queryCatalogue: queryCatalogue,
    getCategories: getCategories,
    findProductById: findProductById,
    availabilityLabel: availabilityLabel,
    formatPrice: formatPrice,
    escapeHtml: escapeHtml,
    detailHash: detailHash,
    productIdFromHash: productIdFromHash,
    renderProductCard: renderProductCard,
    renderProductDetail: renderProductDetail
  };
});
