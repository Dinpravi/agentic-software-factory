"use strict";

/**
 * Price block for the product detail page (R1), rendered as an HTML string.
 * Shows "Price on request" when no price exists (R4).
 */

const PRICE_ON_REQUEST_TEXT = "Price on request";

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatAmount(amount, currency) {
  return `${amount.toFixed(2)} ${currency}`;
}

function renderPriceBlock(priceResult) {
  if (!priceResult || priceResult.kind === "on-request") {
    return (
      '<div class="price-block" data-price-kind="on-request">' +
      `<span class="price-block__value">${escapeHtml(PRICE_ON_REQUEST_TEXT)}</span>` +
      "</div>"
    );
  }

  const label = priceResult.kind === "customer" ? "Your price" : "List price";
  return (
    `<div class="price-block" data-price-kind="${escapeHtml(priceResult.kind)}">` +
    `<span class="price-block__label">${escapeHtml(label)}</span> ` +
    `<span class="price-block__value">${escapeHtml(formatAmount(priceResult.amount, priceResult.currency))}</span>` +
    "</div>"
  );
}

module.exports = { renderPriceBlock, escapeHtml, formatAmount, PRICE_ON_REQUEST_TEXT };
