# Performance

Two kinds of checks: one guards query plans and runs with every test run, the other is a load test you run against a server.

## 1. Query plans (automatic)

`apps/api/test/performance.test.ts` serves the main screens through the real API and records every query MongoDB receives:
- the storefront: home, product list, product page, checkout
- the dashboard: inventory list and search, overview, a shop sale, orders, customers, activity, stock history, barcode lookup

It then asks MongoDB how it would run each query and fails if:

- any query reads a whole collection (`COLLSCAN`), apart from the small platform tables `plans` and `theme_templates`, or
- a paged list (products, orders, customers, audit log, stock history, purchase orders, invoices, payments, jobs) has to be sorted in memory instead of read in index order.

Small in-memory sorts of sets an index has already narrowed (a product's variants, an order's lines, a store's themes) are allowed.

## 2. Load test (manual)

```
pnpm --filter @platform/api perf
# options: PERF_BASE=http://host:4000  PERF_ROOT=<ROOT_DOMAIN>  PERF_SECONDS=10  PERF_TILLS=10
```

It signs up its own store (`perf-<time>`), adds 41 products and runs:

| Scenario | What it does |
|---|---|
| Storefront: product list | 20 visitors browsing the product list |
| Storefront: product page | 20 visitors opening one product |
| Dashboard: inventory list | 20 dashboard users loading Inventory |
| Busy store | 10 tills selling different items at the same moment |
| Last stock | 10 tills racing to sell 3× more of one item than is in stock |

The run passes only if no item was oversold and every unit sold is in the stock ledger. Sales are counted from the ledger rather than from the responses, because a sale the client gave up waiting for can still have gone through.

### Results so far

These were measured on a development laptop: Windows 11, MongoDB and Redis in Docker Desktop with a 3.7 GB VM, and the API started with `tsx`. Other programs kept the CPU around 75% busy the whole time. Identical runs varied by 2–5×, so take these as a floor, not a benchmark. Run the test again on the real server before launch.

| Scenario | req/s | p50 | p97.5 | p99 |
|---|---|---|---|---|
| Storefront: product list | 135 | 126 ms | 340 ms | 398 ms |
| Storefront: product page | 165 | 102 ms | 332 ms | 430 ms |
| Dashboard: inventory list | 143 | 133 ms | 247 ms | 285 ms |
| Busy store, 10 tills | 11 | 405 ms | 3.7 s | 4.9 s |
| Last stock, 10 tills, 300 sales for 100 units | 18 | 104 ms | 3.8 s | 4.8 s |

Stock was correct in every run: exactly 100 sold, 200 refused as out of stock, 0 left.

Two changes were made after these sales numbers were taken. Both target the slow tail:

- **Order numbers.** They are now taken outside the sale's transaction. Before, every sale in a store wrote the same counter document, so concurrent sales of different items aborted each other. The trade-off: a sale that fails after getting its number leaves a gap in order numbers. Tax invoice numbers are made elsewhere and stay gap-free.
- **Retries.** Write conflicts are now retried with a growing, randomised wait instead of immediately. Tries give up after 8 seconds and answer `503 BUSY` ("The store is very busy right now. Please try again.") instead of a server error. This also fixed a bug: the MongoDB driver sometimes leaves a conflict's retry label out of its label set, so those conflicts were never retried and returned 500.

A sale also now checks stock with a plain read before opening a transaction. Once an item has sold out, further attempts are refused at once instead of competing with real sales. The transaction still re-checks atomically, so this check can never cause overselling.

### Known limit

Every sale of one item writes the same stock record, so sales of that item are processed one after another. With dozens of tills selling the very same item at the very same moment, each sale waits its turn: correct, but slow, with a test of 50 at once reaching several seconds per sale. A shop with a few tills won't come close. If that ever changes (a flash sale on the website, for example), the next step is a queue per item for website orders.

### Before launch

On the production server, with production settings (`NODE_ENV=production`, normal log level, the API behind Caddy):

1. Run `pnpm --filter @platform/api perf` against it. It creates a throwaway `perf-…` store; suspend or delete it afterwards from the platform admin.
2. Targets for a first launch: storefront p97.5 under 500 ms at 20 concurrent visitors, sales p97.5 under 1 s with 10 tills, and no `FAIL` line.
