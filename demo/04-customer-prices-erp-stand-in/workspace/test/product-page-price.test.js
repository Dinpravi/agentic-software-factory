"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createErpStandIn } = require("../src/erp-stand-in.js");
const { createLoginStandIn } = require("../src/login-stand-in.js");
const { renderProductPage } = require("../src/product-page.js");
const { resolvePrice } = require("../src/price-service.js");

// Fictional test data only.
const erp = createErpStandIn({
  listPrices: {
    "TEST-SKU-A": { amount: 100, currency: "EUR" },
    "TEST-SKU-B": { amount: 20, currency: "EUR" },
  },
  customerPrices: {
    "TEST-CUST-1": { "TEST-SKU-A": { amount: 80, currency: "EUR" } },
  },
});

const login = createLoginStandIn({
  "test-token-distributor": { id: "u1", role: "distributor", customerId: "TEST-CUST-1" },
  "test-token-consumer": { id: "u2", role: "consumer", customerId: null },
});

const productA = { sku: "TEST-SKU-A", name: "Test Product A" };
const productB = { sku: "TEST-SKU-B", name: "Test Product B" };
const productNoPrice = { sku: "TEST-SKU-NONE", name: "Test Product Without Price" };

test("[evidence T-20261205-8eb6863b75ce AC1] logged-in distributor sees own price in the product page price block", () => {
  const html = renderProductPage({ product: productA, sessionToken: "test-token-distributor", erp, login });
  assert.match(html, /class="price-block"/);
  assert.match(html, /data-price-kind="customer"/);
  assert.match(html, /80\.00 EUR/);
  assert.doesNotMatch(html, /100\.00 EUR/);
});

test("[evidence T-20261205-8eb6863b75ce AC2] visitor who is not logged in sees the list price", () => {
  const html = renderProductPage({ product: productA, sessionToken: undefined, erp, login });
  assert.match(html, /class="price-block"/);
  assert.match(html, /data-price-kind="list"/);
  assert.match(html, /100\.00 EUR/);
  assert.doesNotMatch(html, /80\.00 EUR/);
});

test("[evidence T-20261205-8eb6863b75ce AC2] unknown session token is treated as not logged in and sees the list price", () => {
  const html = renderProductPage({ product: productA, sessionToken: "not-a-real-token", erp, login });
  assert.match(html, /data-price-kind="list"/);
  assert.match(html, /100\.00 EUR/);
});

test("logged-in non-distributor sees the list price", () => {
  const html = renderProductPage({ product: productA, sessionToken: "test-token-consumer", erp, login });
  assert.match(html, /data-price-kind="list"/);
  assert.match(html, /100\.00 EUR/);
});

test("[evidence T-20261205-8eb6863b75ce AC3] Price on request is shown when the ERP has no price for the product", () => {
  const anonymous = renderProductPage({ product: productNoPrice, erp, login });
  assert.match(anonymous, /data-price-kind="on-request"/);
  assert.match(anonymous, /Price on request/);

  const distributor = renderProductPage({
    product: productB,
    sessionToken: "test-token-distributor",
    erp,
    login,
  });
  assert.match(distributor, /data-price-kind="on-request"/);
  assert.match(distributor, /Price on request/);
});

test("prices are read from the ERP client", () => {
  const calls = [];
  const spyErp = {
    getListPrice(sku) {
      calls.push(["list", sku]);
      return { amount: 5, currency: "EUR" };
    },
    getCustomerPrice(customerId, sku) {
      calls.push(["customer", customerId, sku]);
      return { amount: 4, currency: "EUR" };
    },
  };
  assert.deepEqual(resolvePrice({ erp: spyErp, user: null, sku: "X" }), { kind: "list", amount: 5, currency: "EUR" });
  assert.deepEqual(
    resolvePrice({ erp: spyErp, user: { role: "distributor", customerId: "C" }, sku: "X" }),
    { kind: "customer", amount: 4, currency: "EUR" }
  );
  assert.deepEqual(calls, [["list", "X"], ["customer", "C", "X"]]);
});

test("product name is HTML-escaped", () => {
  const html = renderProductPage({ product: { sku: "TEST-SKU-A", name: "<b>x</b>" }, erp, login });
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
});
