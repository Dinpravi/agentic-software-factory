// Acceptance tests for the Apex Industrial landing page.
// Uses only Node.js built-ins (node:test, node:assert, node:fs) — no third-party packages.
// Run with: node --test tests/

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "css", "styles.css"), "utf8");

function attrValues(source, tag, attr) {
  const re = new RegExp(`<${tag}\\b[^>]*\\s${attr}="([^"]*)"`, "gi");
  return [...source.matchAll(re)].map((m) => m[1]);
}

function ids(source) {
  return new Set([...source.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
}

function sectionById(id) {
  const re = new RegExp(`<section\\b[^>]*id="${id}"[^>]*>([\\s\\S]*?)</section>`, "i");
  const match = html.match(re);
  return match ? match[1] : null;
}

test("AC1: Homepage renders successfully", () => {
  assert.match(html, /^<!DOCTYPE html>/i, "starts with an HTML5 doctype");
  assert.match(html, /<html\b[^>]*lang="en"/i, "declares a document language");
  assert.match(html, /<meta\s+charset="UTF-8">/i);
  assert.match(html, /<title>[^<]*Apex Industrial[^<]*<\/title>/i);
  assert.match(html, /<h1\b[^>]*>[^<]+<\/h1>/i, "has a main headline");
  for (const tag of ["html", "head", "body", "header", "main", "footer", "nav"]) {
    const open = (html.match(new RegExp(`<${tag}\\b`, "gi")) || []).length;
    const close = (html.match(new RegExp(`</${tag}>`, "gi")) || []).length;
    assert.equal(open, 1, `exactly one <${tag}>`);
    assert.equal(close, 1, `<${tag}> is closed`);
  }
  // Hero section with headline, supporting text and View Products button (R2)
  const hero = sectionById("home");
  assert.ok(hero, "hero section exists");
  assert.match(hero, /<h1\b/);
  assert.match(hero, /class="hero-text"/);
  assert.match(hero, /<a\b[^>]*href="#products"[^>]*>\s*View Products\s*<\/a>/);
});

test("AC2: All four navigation links work", () => {
  const nav = html.match(/<nav\b[\s\S]*?<\/nav>/i);
  assert.ok(nav, "navigation exists");
  const links = [...nav[0].matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/gi)].map((m) => ({
    href: m[1],
    label: m[2].trim(),
  }));
  assert.deepEqual(
    links.map((l) => l.label),
    ["Home", "Products", "About Us", "Contact"]
  );
  const allIds = ids(html);
  for (const { href, label } of links) {
    assert.ok(href.startsWith("#"), `${label} is an in-page link`);
    assert.ok(allIds.has(href.slice(1)), `${label} target ${href} exists`);
  }
  // Every in-page link on the page resolves to an existing element.
  for (const href of attrValues(html, "a", "href").filter((h) => h.startsWith("#"))) {
    assert.ok(allIds.has(href.slice(1)), `anchor ${href} resolves`);
  }
});

test("AC3: Three featured products are displayed", () => {
  const products = sectionById("products");
  assert.ok(products, "products section exists");
  const cards = products.match(/<li class="product-card">[\s\S]*?<\/li>/g) || [];
  assert.equal(cards.length, 3, "exactly three product cards");
  for (const card of cards) {
    assert.match(card, /<h3 class="product-name">[^<]+<\/h3>/, "product has a name");
    assert.match(card, /<p class="product-description">\s*\S[\s\S]*?<\/p>/, "product has a description");
    assert.match(card, /<img\b[^>]*src="assets\/images\/[^"]+\.svg"/, "product has a placeholder image");
  }
});

test("AC4: Layout adapts to mobile and desktop screen sizes", () => {
  assert.match(html, /<meta\s+name="viewport"\s+content="width=device-width, initial-scale=1">/);
  assert.match(css, /\.product-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3, 1fr\)/, "desktop: 3 columns");
  assert.match(css, /@media \(max-width: 1024px\)/, "tablet breakpoint");
  assert.match(css, /@media \(max-width: 640px\)/, "mobile breakpoint");
  const mobile = css.slice(css.indexOf("@media (max-width: 640px)"));
  assert.match(mobile, /\.product-grid[\s\S]*?grid-template-columns:\s*1fr/, "mobile: single column");
  assert.match(css, /img\s*\{[^}]*max-width:\s*100%/, "images scale down");
});

test("AC5: No broken image assets or obvious rendering errors", () => {
  const assetRefs = [
    ...attrValues(html, "img", "src"),
    ...attrValues(html, "link", "href").filter((h) => !h.startsWith("http")),
  ];
  assert.ok(assetRefs.length >= 5, "page references local assets");
  for (const ref of assetRefs) {
    assert.ok(!/^https?:\/\//.test(ref), `${ref} is local`);
    const file = path.join(ROOT, ref);
    assert.ok(fs.existsSync(file), `asset ${ref} exists`);
    const content = fs.readFileSync(file, "utf8");
    assert.ok(content.trim().length > 0, `asset ${ref} is not empty`);
    if (ref.endsWith(".svg")) {
      assert.match(content, /<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, `${ref} is valid SVG`);
      assert.match(content, /<\/svg>\s*$/, `${ref} is closed`);
    }
  }
  // Duplicate IDs would break anchors and labels.
  const idList = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(idList).size, idList.length, "no duplicate ids");
});

test("AC6: Page uses semantic HTML and accessible labels", () => {
  assert.match(html, /<nav\b[^>]*aria-label="Main navigation"/);
  assert.match(html, /<a class="skip-link" href="#main">/);
  assert.match(html, /<address\b/);
  for (const id of ["home", "products", "about", "contact"]) {
    const re = new RegExp(`<section\\b[^>]*id="${id}"[^>]*aria-labelledby="([^"]+)"`);
    const match = html.match(re);
    assert.ok(match, `section #${id} has aria-labelledby`);
    assert.ok(ids(html).has(match[1]), `label ${match[1]} exists`);
  }
  // Every image has an alt attribute.
  const imgs = html.match(/<img\b[^>]*>/gi) || [];
  for (const img of imgs) {
    assert.match(img, /\salt="/, `image has alt: ${img}`);
  }
  // Product images have descriptive (non-empty) alt text.
  const productImgs = imgs.filter((i) => i.includes("product-image"));
  for (const img of productImgs) {
    assert.match(img, /\salt="[^"]+"/);
  }
  // Heading levels do not skip (h1 -> h2 -> h3).
  const levels = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  assert.equal(levels[0], 1);
  for (let i = 1; i < levels.length; i++) {
    assert.ok(levels[i] - levels[i - 1] <= 1, "heading levels do not skip");
  }
});
