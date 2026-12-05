"use strict";

/**
 * Decides which price a user sees for a product.
 *
 * R2: logged-in distributors see their customer-specific price;
 *     everyone else sees the list price.
 * R3: prices are read from the ERP (passed in as `erp`, see erp-stand-in.js).
 * R4: when the ERP has no price for the product, the result is "on-request".
 *
 * Returns one of:
 *   { kind: "customer",   amount, currency }
 *   { kind: "list",       amount, currency }
 *   { kind: "on-request" }
 */

function isLoggedInDistributor(user) {
  return Boolean(user && user.role === "distributor" && user.customerId);
}

function isValidPrice(price) {
  return Boolean(
    price &&
      typeof price.amount === "number" &&
      Number.isFinite(price.amount) &&
      typeof price.currency === "string" &&
      price.currency.length > 0
  );
}

function resolvePrice({ erp, user, sku }) {
  if (!erp) throw new Error("resolvePrice: an ERP client is required");

  if (isLoggedInDistributor(user)) {
    const price = erp.getCustomerPrice(user.customerId, sku);
    if (isValidPrice(price)) {
      return { kind: "customer", amount: price.amount, currency: price.currency };
    }
    return { kind: "on-request" };
  }

  const price = erp.getListPrice(sku);
  if (isValidPrice(price)) {
    return { kind: "list", amount: price.amount, currency: price.currency };
  }
  return { kind: "on-request" };
}

module.exports = { resolvePrice, isLoggedInDistributor };
