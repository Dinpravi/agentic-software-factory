// Acceptance tests for the Apex Industrial product catalogue module.
// Uses only Node.js built-ins (node:test, node:assert, node:fs) — no third-party packages.
// Run with: node --test tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Catalogue = require("../js/catalogue.js");

const ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(ROOT, "data", "products.json");
const data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
const products = data.products;
const catalogueHtml = fs.readFileSync(path.join(ROOT, "catalogue.html"), "utf8");
const pageScript = fs.readFileSync(path.join(ROOT, "js", "catalogue-page.js"), "utf8");
const coreScript = fs.readFileSync(path.join(ROOT, "js", "catalogue.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

const ids = (list) => list.map((p) => p.id).sort();

function validProduct(overrides) {
  return Object.assign(
    {
      id: "T-001",
      sku: "TST-0001",
      name: "Test Machine",
      category: "Machining",
      description: "A fictional machine used only in tests.",
      price: 1000,
      availability: "in_stock",
      specifications: { Power: "1 kW" },
    },
    overrides
  );
}

function errorFields(result) {
  return result.errors.map((e) => e.field);
}

test("AC1: At least 10 products are loaded from the local product data file", () => {
  assert.ok(Array.isArray(products), "data file contains a products list");
  assert.ok(products.length >= 10, `expected at least 10 products, got ${products.length}`);
  const result = Catalogue.validateCatalogue(data);
  assert.deepEqual(result.errors, [], "the shipped data file is valid");
  assert.equal(result.valid, true);

  // Every product has all fields required by R2, with unique IDs and SKUs.
  for (const product of products) {
    for (const field of Catalogue.REQUIRED_FIELDS) {
      assert.ok(field in product, `${product.id} has ${field}`);
    }
  }
  assert.equal(new Set(products.map((p) => p.id)).size, products.length, "product IDs are unique");
  assert.equal(new Set(products.map((p) => p.sku)).size, products.length, "SKUs are unique");

  // The page loads the data from the local JSON file only (R8).
  assert.match(pageScript, /DATA_URL\s*=\s*"data\/products\.json"/);
  for (const [name, source] of [
    ["catalogue.html", catalogueHtml],
    ["js/catalogue-page.js", pageScript],
    ["js/catalogue.js", coreScript],
    ["data/products.json", JSON.stringify(data)],
  ]) {
    assert.doesNotMatch(source, /https?:\/\//, `${name} references no external URL`);
  }
  assert.match(catalogueHtml, /<script src="js\/catalogue\.js"><\/script>/);
  assert.match(catalogueHtml, /<script src="js\/catalogue-page\.js"><\/script>/);
  assert.match(indexHtml, /<a\b[^>]*href="catalogue\.html"/, "landing page links to the catalogue");
});

test("AC2: Every product displays its name, SKU, category and availability", () => {
  const esc = Catalogue.escapeHtml;
  for (const product of products) {
    const card = Catalogue.renderProductCard(product, data.currency);
    assert.match(card, /^<li class="product-card catalogue-card"/);
    assert.ok(card.includes(`<h3 class="product-name">${esc(product.name)}</h3>`), `${product.id} name`);
    assert.ok(card.includes(`<dd class="product-sku">${esc(product.sku)}</dd>`), `${product.id} SKU`);
    assert.ok(card.includes(`<dd class="product-category">${esc(product.category)}</dd>`), `${product.id} category`);
    const label = Catalogue.availabilityLabel(product.availability);
    assert.ok(card.includes(`>${esc(label)}</dd>`), `${product.id} availability`);
    assert.ok(card.includes(`href="${esc(Catalogue.detailHash(product.id))}"`), `${product.id} links to detail view`);
  }
  // With no search or filters, every product is listed.
  assert.equal(Catalogue.queryCatalogue(products, {}).length, products.length);
  // The page provides the responsive card grid container.
  assert.match(catalogueHtml, /<ul id="catalogue-grid" class="product-grid catalogue-grid"><\/ul>/);
  // Rendered text is HTML-escaped.
  const tricky = validProduct({ name: "<b>Bold & Co</b>" });
  assert.ok(Catalogue.renderProductCard(tricky, "USD").includes("&lt;b&gt;Bold &amp; Co&lt;/b&gt;"));
});

test("AC3: Search works using product name, SKU and description", () => {
  // By name (case-insensitive)
  assert.deepEqual(ids(Catalogue.searchProducts(products, "hydraulic press")), ["P-002"]);
  assert.deepEqual(ids(Catalogue.searchProducts(products, "FORKLIFT")), ["P-010"]);
  // By SKU (full and partial, case-insensitive)
  assert.deepEqual(ids(Catalogue.searchProducts(products, "APX-CNC-0500")), ["P-001"]);
  assert.deepEqual(ids(Catalogue.searchProducts(products, "apx-lcu")), ["P-012"]);
  // By description only (word not in any name or SKU)
  assert.deepEqual(ids(Catalogue.searchProducts(products, "pallet changer")), ["P-012"]);
  assert.deepEqual(ids(Catalogue.searchProducts(products, "emission-free")), ["P-010"]);
  // Empty query returns everything; unknown query returns nothing.
  assert.equal(Catalogue.searchProducts(products, "   ").length, products.length);
  assert.equal(Catalogue.searchProducts(products, "no-such-product-xyz").length, 0);
  // Search does not match on other fields such as category or specifications.
  assert.deepEqual(Catalogue.searchProducts(products, "Power & Air"), []);
  // The page offers a labelled search input.
  assert.match(catalogueHtml, /<label for="catalogue-search">/);
  assert.match(catalogueHtml, /<input id="catalogue-search"[^>]*type="search"/);
});

test("AC4: Category and availability filters work correctly", () => {
  const machining = Catalogue.filterProducts(products, { category: "Machining" });
  assert.deepEqual(ids(machining), ["P-001", "P-004", "P-011"]);
  assert.ok(machining.every((p) => p.category === "Machining"));

  const inStock = Catalogue.filterProducts(products, { availability: "in_stock" });
  assert.deepEqual(ids(inStock), ["P-001", "P-003", "P-006", "P-007", "P-009", "P-012"]);

  const outOfStock = Catalogue.filterProducts(products, { availability: "out_of_stock" });
  assert.deepEqual(ids(outOfStock), ["P-005", "P-010"]);

  // Both filters combined
  const formingInStock = Catalogue.filterProducts(products, {
    category: "Metal Forming",
    availability: "in_stock",
  });
  assert.deepEqual(ids(formingInStock), ["P-009", "P-012"]);

  // Empty / "all" means no restriction
  assert.equal(Catalogue.filterProducts(products, { category: "", availability: "" }).length, products.length);
  assert.equal(Catalogue.filterProducts(products, { category: "all", availability: "all" }).length, products.length);

  // Search and filters combined
  assert.deepEqual(
    ids(Catalogue.queryCatalogue(products, { query: "steel", category: "Welding" })),
    ["P-005", "P-006"]
  );
  assert.deepEqual(
    ids(Catalogue.queryCatalogue(products, { query: "steel", category: "Welding", availability: "in_stock" })),
    ["P-006"]
  );

  // Category options come from the data.
  assert.deepEqual(Catalogue.getCategories(products), [
    "Machining",
    "Material Handling",
    "Metal Forming",
    "Power & Air",
    "Welding",
  ]);
  // The page offers labelled category and availability filters.
  assert.match(catalogueHtml, /<label for="category-filter">/);
  assert.match(catalogueHtml, /<select id="category-filter"/);
  assert.match(catalogueHtml, /<label for="availability-filter">/);
  assert.match(catalogueHtml, /<select id="availability-filter"/);
});

test("AC5: Product detail view displays complete technical specifications", () => {
  const esc = Catalogue.escapeHtml;
  for (const product of products) {
    const detail = Catalogue.renderProductDetail(product, data.currency);
    assert.ok(detail.includes(esc(product.name)), `${product.id} name`);
    assert.ok(detail.includes(`<dd class="product-id">${esc(product.id)}</dd>`), `${product.id} id`);
    assert.ok(detail.includes(`<dd class="product-sku">${esc(product.sku)}</dd>`), `${product.id} SKU`);
    assert.ok(detail.includes(`<dd class="product-category">${esc(product.category)}</dd>`), `${product.id} category`);
    assert.ok(detail.includes(esc(product.description)), `${product.id} description`);
    assert.ok(detail.includes(esc(Catalogue.formatPrice(product.price, data.currency))), `${product.id} price`);
    assert.ok(detail.includes(esc(Catalogue.availabilityLabel(product.availability))), `${product.id} availability`);

    const specKeys = Object.keys(product.specifications);
    const rows = detail.match(/<tr>[\s\S]*?<\/tr>/g) || [];
    assert.equal(rows.length, specKeys.length, `${product.id} shows every specification`);
    for (const key of specKeys) {
      const row = `<tr><th scope="row">${esc(key)}</th><td>${esc(product.specifications[key])}</td></tr>`;
      assert.ok(detail.includes(row), `${product.id} spec "${key}"`);
    }
  }

  // Detail view is opened via the URL hash.
  assert.equal(Catalogue.productIdFromHash(Catalogue.detailHash("P-007")), "P-007");
  assert.equal(Catalogue.productIdFromHash("#catalogue"), null);
  assert.equal(Catalogue.findProductById(products, "P-007").sku, "APX-CMP-0075");
  assert.equal(Catalogue.findProductById(products, "P-999"), null);
  assert.match(catalogueHtml, /<section id="product-detail"[^>]*hidden>/);
  assert.equal(Catalogue.formatPrice(189500, "USD"), "USD 189,500.00");
});

test("AC6: Invalid product records are detected and reported", async (t) => {
  await t.test("AC6: missing required fields are reported", () => {
    for (const field of Catalogue.REQUIRED_FIELDS) {
      const record = validProduct();
      delete record[field];
      const result = Catalogue.validateProducts([record]);
      assert.equal(result.valid, false, `missing ${field} is invalid`);
      assert.ok(errorFields(result).includes(field), `missing ${field} is reported`);
    }
    const blank = Catalogue.validateProducts([validProduct({ name: "   " })]);
    assert.equal(blank.valid, false, "blank name is invalid");
    assert.ok(errorFields(blank).includes("name"));
  });

  await t.test("AC6: duplicate SKUs are reported", () => {
    const result = Catalogue.validateProducts([
      validProduct({ id: "T-001", sku: "TST-0001" }),
      validProduct({ id: "T-002", sku: "tst-0001" }),
    ]);
    assert.equal(result.valid, false);
    const skuErrors = result.errors.filter((e) => e.field === "sku");
    assert.equal(skuErrors.length, 1);
    assert.equal(skuErrors[0].id, "T-002");
    assert.match(skuErrors[0].message, /duplicate SKU/);
  });

  await t.test("AC6: duplicate product IDs are reported", () => {
    const result = Catalogue.validateProducts([
      validProduct({ id: "T-001", sku: "TST-0001" }),
      validProduct({ id: "T-001", sku: "TST-0002" }),
    ]);
    assert.equal(result.valid, false);
    assert.ok(errorFields(result).includes("id"));
  });

  await t.test("AC6: invalid prices are reported", () => {
    for (const price of [0, -10, "1000", Number.NaN, Number.POSITIVE_INFINITY, 10.999, true, {}]) {
      const result = Catalogue.validateProducts([validProduct({ price })]);
      assert.equal(result.valid, false, `price ${String(price)} is invalid`);
      assert.ok(errorFields(result).includes("price"), `price ${String(price)} is reported`);
    }
    for (const price of [0.01, 99.5, 4350, 189500.0]) {
      assert.equal(Catalogue.validateProducts([validProduct({ price })]).valid, true, `price ${price} is valid`);
    }
  });

  await t.test("AC6: invalid availability statuses are reported", () => {
    for (const availability of ["available", "IN_STOCK", "sold out", 1, true]) {
      const result = Catalogue.validateProducts([validProduct({ availability })]);
      assert.equal(result.valid, false, `availability ${String(availability)} is invalid`);
      assert.ok(errorFields(result).includes("availability"));
    }
    for (const availability of Catalogue.AVAILABILITY_STATUSES) {
      assert.equal(Catalogue.validateProducts([validProduct({ availability })]).valid, true);
    }
  });

  await t.test("AC6: invalid technical specifications are reported", () => {
    for (const specifications of [{}, [], "1 kW", { Power: "" }]) {
      const result = Catalogue.validateProducts([validProduct({ specifications })]);
      assert.equal(result.valid, false, `specifications ${JSON.stringify(specifications)} are invalid`);
      assert.ok(errorFields(result).includes("specifications"));
    }
  });

  await t.test("AC6: malformed catalogue files are reported", () => {
    assert.equal(Catalogue.validateProducts("not a list").valid, false);
    assert.equal(Catalogue.validateProducts([null]).valid, false);
    assert.equal(Catalogue.validateCatalogue(null).valid, false);
    assert.equal(Catalogue.validateCatalogue({ currency: "USD" }).valid, false);
    const noCurrency = Catalogue.validateCatalogue({ products: [validProduct()] });
    assert.equal(noCurrency.valid, false);
    assert.ok(errorFields(noCurrency).includes("currency"));
  });

  await t.test("AC6: a data file with one bad record is rejected as a whole", () => {
    const tampered = JSON.parse(JSON.stringify(data));
    tampered.products[3].price = -1;
    tampered.products[4].sku = tampered.products[0].sku;
    tampered.products[5].availability = "unknown";
    const result = Catalogue.validateCatalogue(tampered);
    assert.equal(result.valid, false);
    assert.deepEqual(errorFields(result).sort(), ["availability", "price", "sku"]);
    for (const error of result.errors) {
      assert.ok(error.message.length > 0, "each error has a readable message");
    }
  });
});
