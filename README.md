# B2B-Website: multi-tenant store platform

Store businesses get a website at `storename.<domain>`, an inventory system, and a theme editor. One codebase, one database; every tenant row carries `store_id`.

**Status: Phase 2.** Phase 1: setup, tenancy, repository layer, signup, storefront, theme editor, basic inventory, sample data. Phase 2: CSV import/export, suppliers and purchase orders, website checkout (cash on delivery) and in-store POS, order statuses, customers, reports with background exports.

## Layout

| Path | What |
| --- | --- |
| `apps/api` | Express 5 + Mongoose REST API (`/api/v1`) |
| `apps/web-store` | Public storefront on `<store>.<domain>`; platform landing + signup on the root domain |
| `apps/dashboard` | Store owner dashboard, served at `<store>.<domain>/admin` |
| `packages/shared` | Zod schemas, theme logic, money helpers (used by API and frontends) |
| `packages/ui` | Shared React components and the seasonal effect canvas |

## Run locally

Requires Node 20+ and pnpm 10.

```bash
pnpm install
cp .env.example apps/api/.env      # then set STORE_JWT_SECRET
docker compose up -d               # MongoDB (replica set, needed for transactions) + Redis
pnpm seed                          # two sample stores: demo, second
pnpm dev                           # API :4000, storefront :5173, dashboard :5174
```

Open http://demo.localhost:5173 (the storefront) and http://demo.localhost:5173/admin. Log in with `owner@demo.test` / `demo-password-1`. Signup is at http://localhost:5173.

No Docker? Run `pnpm --filter @platform/api db:memory`, copy the `MONGO_URL` it prints into `apps/api/.env` and leave `REDIS_URL` unset. Data is lost when the process stops.

Tests: `pnpm test` (uses an in-memory MongoDB; covers tenant isolation, stock concurrency, concurrent last-unit sales and purchase-order receipts, idempotency, order expiry, roles, refresh-token reuse, theme rules, reports).

## Environment (`apps/api/.env`)

| Variable | Default | Notes |
| --- | --- | --- |
| `MONGO_URL` | (required) | Must point at a replica set |
| `REDIS_URL` | unset | Unset = in-process cache and jobs run in-process (order-expiry timers lost on restart). Required in production and with more than one API instance |
| `ROOT_DOMAIN` | `localhost` | Stores live at `<sub>.ROOT_DOMAIN` |
| `STORE_JWT_SECRET` | (required) | 32+ random characters |
| `PORT` | `4000` | |
| `TRUST_PROXY` | `0` | Set to `1` behind a reverse proxy |
| `PLATFORM_NAME` | `Platform` | |
| `ORDER_EXPIRY_MINUTES` | `60` | Website orders still `new` after this long are cancelled and restocked |

Frontends read `VITE_ROOT_DOMAIN` and `VITE_PLATFORM_NAME` (defaults `localhost`, `Platform`).

## API endpoints

The tenant comes from the Host header. Store routes need `Authorization: Bearer <access token>`.

| Method | Path | Who | Purpose |
| --- | --- | --- | --- |
| GET | `/healthz`, `/readyz` | anyone | Liveness / Mongo + Redis readiness |
| GET | `/api/v1/subdomains/:name/availability` | anyone | Signup check |
| POST | `/api/v1/signup` | anyone (5/hour/IP) | Create store + owner + starter themes |
| GET | `/api/v1/storefront` | visitors | Store info + live theme |
| GET | `/api/v1/storefront/products`, `/products/:id`, `/categories` | visitors | Online catalogue (no cost prices) |
| POST | `/api/v1/auth/login`, `/refresh`, `/logout` | store users | Rate-limited login; rotating refresh cookie |
| GET | `/api/v1/auth/me` | store users | Current user + store |
| GET | `/api/v1/store`, `/store/overview` | store users | Settings, stock summary |
| PATCH | `/api/v1/store` | owner | Name, about, contact, default language |
| GET | `/api/v1/products` | store users | List (`search`, `status`, `low_stock=1`, `page`) |
| POST / GET / PATCH | `/api/v1/products`, `/products/:id` | owner, manager (staff read-only) | Products with variants; archive via `status` |
| POST | `/api/v1/products/:id/variants` | owner, manager | Add variant |
| PATCH | `/api/v1/variants/:id` | owner, manager | Edit variant (not quantity) |
| POST | `/api/v1/variants/:id/adjustments` | owner, manager | Stock change + movement record; `Idempotency-Key` header |
| GET | `/api/v1/variants/:id/movements` | store users | Stock history |
| GET / POST | `/api/v1/themes` | owner | List (with live theme) / create |
| PATCH / DELETE | `/api/v1/themes/:id` | owner | Edit / delete (not the selected theme) |
| POST | `/api/v1/themes/:id/duplicate`, `/themes/:id/activate` | owner | Copy / make live (or fallback) |
| PUT | `/api/v1/themes/mode` | owner | `manual` or `automatic` |
| POST | `/api/v1/storefront/orders` | visitors (10/hour/IP) | Cash-on-delivery checkout; prices from the database; `Idempotency-Key` |
| GET | `/api/v1/products/export` | store users | Products and variants as CSV |
| POST | `/api/v1/products/import` | owner, manager | CSV body (`text/csv`, 2 MB); runs as a background job, upserts by SKU |
| GET | `/api/v1/variants/lookup?code=`, `/variants/search?q=` | store users | POS barcode/SKU scan and SKU search |
| GET / POST / PATCH | `/api/v1/suppliers`, `/suppliers/:id` | owner, manager | Suppliers |
| GET / POST | `/api/v1/purchase-orders`, `/purchase-orders/:id` | owner, manager | List (`status`, `supplier_id`) / create draft / detail |
| POST | `/api/v1/purchase-orders/:id/order`, `/cancel` | owner, manager | Draft → ordered; draft or ordered → cancelled |
| POST | `/api/v1/purchase-orders/:id/receive` | owner, manager | `{ lines: [{ item_id, quantity }] }`; adds stock, sets cost price, refuses over-receiving; `Idempotency-Key` |
| GET | `/api/v1/orders` | store users | List (`status`, `channel`, `customer_id`, `search` = order number) |
| POST | `/api/v1/orders` | store users | In-store POS sale (starts as `delivered`); `Idempotency-Key` |
| GET | `/api/v1/orders/:id` | store users | Order with items and customer |
| POST | `/api/v1/orders/:id/status` | owner, manager | Forward-only status change; `cancelled`/`refunded` restock once |
| GET / POST | `/api/v1/customers`, `/customers/:id` | store users | List (`search`) / create / detail with totals and orders |
| PATCH | `/api/v1/customers/:id` | owner, manager | Edit customer |
| GET | `/api/v1/reports/summary`, `/sales`, `/best-sellers`, `/low-stock` | owner, manager | `from`, `to` (dates), `period` = `day`/`week`/`month`, in the store's time zone |
| POST | `/api/v1/reports/exports` | owner, manager | `{ report, from, to, period }`; queues a CSV export job |
| GET | `/api/v1/jobs`, `/jobs/:id`, `/jobs/:id/download` | owner, manager | Background job status and CSV download |

Errors are `{ "error": { "code", "message", "details"? } }` with stable codes (`VALIDATION_ERROR`, `ALREADY_EXISTS`, `INSUFFICIENT_STOCK`, `OUT_OF_STOCK`, `INVALID_TRANSITION`, `INVALID_STATUS`, `OVER_RECEIVE`, `THEME_IS_SELECTED`, `STORE_NOT_FOUND`, ...).

## Design notes

- **Tenant isolation:** a Mongoose plugin throws on any tenant-collection query or aggregate without `store_id`; repositories inject it. Access tokens carry the store as their audience, so a token from one store is rejected on another's host.
- **MySQL later:** all Mongo code is in `apps/api/src/db.ts`. Routes see repositories and plain objects with string UUIDv7 ids and snake_case fields. Money is stored as integer paisa.
- **Stock:** quantity only changes through adjustments. The conditional `$inc` and the movement insert share a transaction, so stock can't go negative or drift.
- **Themes:** values are validated (hex colours, allow-listed fonts, enum effects), so a theme cannot inject code. Automatic mode picks the shortest scheduled window covering today, otherwise the selected theme.
- **Orders:** POS and website orders share one path. Each line's stock drops through the same conditional `$inc` inside one transaction, so two buyers can't both get the last unit and an order is all-or-nothing. Status changes are conditional updates from an allowed status, which is why a cancel or refund restocks exactly once. Order items keep price and cost snapshots, which the reports read.
- **Purchase orders:** receiving locks the PO row for the transaction and refuses a line that would pass the ordered quantity, so concurrent receipts can't over-count.
- **Jobs:** CSV imports, report exports and order expiry go through BullMQ when `REDIS_URL` is set (retries, survives restarts); otherwise they run in-process.
