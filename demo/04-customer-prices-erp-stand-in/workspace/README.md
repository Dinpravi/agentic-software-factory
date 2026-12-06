# Customer-specific prices (Demo 4)

The factory generated this project from ticket `T-20261205-8eb6863b75ce`: a
price service, the product page's price block, and local stand-ins for the
ERP and the login provider. Everything uses fictional data. Nothing connects
to a real ERP, login provider, API or service.

| File | Made by | What it is |
|---|---|---|
| `src/price-service.js` | factory | Decides which price a user sees |
| `src/price-block.js` | factory | Renders the price block |
| `src/product-page.js` | factory | Renders the product detail page |
| `src/erp-stand-in.js` | factory | Stand-in for the ERP: fictional prices |
| `src/login-stand-in.js` | factory | Stand-in for the login provider: fictional sessions |
| `test/product-page-price.test.js` | factory | Tests for the criteria (7 tests) |
| `package.json` | factory | Module type and test script |
| `index.html`, `styles.css`, `browser-demo.js`, `serve-demo.js` | hand-written | Browser demo (below) |

## Run the tests

Only Node.js is needed (no install step):

```bash
node --test        # or: npm test
```

## Browser demo

A product detail page in the browser that uses the modules above. It has no
pricing logic of its own: every price comes from `price-service.js` with
the ERP and login stand-ins.

### Launch it

```bash
node serve-demo.js
```

Then open <http://127.0.0.1:8080/>. Stop it with `Ctrl+C`. If port 8080 is
taken, use another one: `PORT=8081 node serve-demo.js`.

- `serve-demo.js` uses only Node.js built-ins. It listens on `127.0.0.1`
  only and serves only the demo's own files.
- The modules are CommonJS. The server wraps each one so the browser can
  load it; the files on disk are not changed.
- Opening `index.html` directly from disk does not work: the page shows a
  message asking you to use the server.

### Try it

Pick a **User** and a **Product**. The page updates as soon as either one
changes, and shows the product name, SKU, description, applicable price and
price type.

Expected results, from the stand-ins' fictional data:

| User | DEMO-SKU-001 | DEMO-SKU-002 | DEMO-SKU-999 (unknown) |
|---|---|---|---|
| Guest | List price 100.00 EUR | List price 49.50 EUR | Price on request |
| Distributor 1 | Your price 82.00 EUR | Your price 40.00 EUR | Price on request |
| Distributor 2 | Your price 88.75 EUR | Price on request | Price on request |
| Consumer | List price 100.00 EUR | List price 49.50 EUR | Price on request |

Distributor 2 has no price of their own for DEMO-SKU-002, so the page shows
"Price on request". That is the behaviour the factory built. Whether a
distributor should see the list price instead is still an open question for
sales (see the ticket report).
