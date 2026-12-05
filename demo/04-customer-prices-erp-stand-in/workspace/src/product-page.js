"use strict";

/**
 * Product detail page renderer. Includes the price block (R1), whose price is
 * chosen by the price service from ERP data (R2, R3, R4).
 *
 * Usage:
 *   renderProductPage({ product, sessionToken, erp, login })
 *   - product:      { sku, name, description }
 *   - sessionToken: session token of the visitor, or undefined when not logged in
 *   - erp:          ERP client (see erp-stand-in.js)
 *   - login:        login provider client (see login-stand-in.js)
 */

const { resolvePrice } = require("./price-service.js");
const { renderPriceBlock, escapeHtml } = require("./price-block.js");

function renderProductPage({ product, sessionToken, erp, login }) {
  if (!product || !product.sku) throw new Error("renderProductPage: product with sku is required");

  const user = login ? login.getCurrentUser(sessionToken) : null;
  const price = resolvePrice({ erp, user, sku: product.sku });

  return (
    `<article class="product-detail" data-sku="${escapeHtml(product.sku)}">` +
    `<h1 class="product-detail__name">${escapeHtml(product.name || product.sku)}</h1>` +
    (product.description
      ? `<p class="product-detail__description">${escapeHtml(product.description)}</p>`
      : "") +
    renderPriceBlock(price) +
    "</article>"
  );
}

module.exports = { renderProductPage };
