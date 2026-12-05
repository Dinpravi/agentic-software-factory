"use strict";

/**
 * ERP STAND-IN.
 *
 * Replaces the real ERP system (R3: "Prices are read from the ERP system.")
 * for local development and tests. It never connects to any real system.
 * All SKUs, customer IDs and prices below are fictional example data.
 *
 * Interface (keep it narrow so a real ERP adapter can replace this module):
 *   getListPrice(sku)                     -> { amount, currency } | null
 *   getCustomerPrice(customerId, sku)     -> { amount, currency } | null
 */

const DEFAULT_DATA = {
  listPrices: {
    "DEMO-SKU-001": { amount: 100.0, currency: "EUR" },
    "DEMO-SKU-002": { amount: 49.5, currency: "EUR" },
  },
  customerPrices: {
    "FAKE-CUST-0001": {
      "DEMO-SKU-001": { amount: 82.0, currency: "EUR" },
      "DEMO-SKU-002": { amount: 40.0, currency: "EUR" },
    },
    "FAKE-CUST-0002": {
      "DEMO-SKU-001": { amount: 88.75, currency: "EUR" },
    },
  },
};

function copyPrice(price) {
  if (!price) return null;
  return { amount: price.amount, currency: price.currency };
}

function createErpStandIn(data) {
  const source = data || DEFAULT_DATA;
  const listPrices = source.listPrices || {};
  const customerPrices = source.customerPrices || {};

  return {
    getListPrice(sku) {
      return copyPrice(Object.prototype.hasOwnProperty.call(listPrices, sku) ? listPrices[sku] : null);
    },
    getCustomerPrice(customerId, sku) {
      if (!Object.prototype.hasOwnProperty.call(customerPrices, customerId)) return null;
      const prices = customerPrices[customerId];
      return copyPrice(Object.prototype.hasOwnProperty.call(prices, sku) ? prices[sku] : null);
    },
  };
}

module.exports = { createErpStandIn, DEFAULT_DATA };
