# B2B-Website: multi-tenant store platform

Store businesses get a website at `storename.<domain>`, an inventory system, and a theme editor. One codebase, one database; every tenant row carries `store_id`.

**Status: Phase 4.** Phase 4: security hardening (two-step login, password reset, audit log, cross-site write checks, error tracking), product photos, daily per-store backups with single-store restore, custom domains, PAN/VAT on invoices, MongoDB → MySQL migration tooling, performance checks and production deployment. Phase 3: membership billing (eSewa, Khalti), plans and limits, read-only and suspension rules, staff invites, support requests, and the platform admin app. Phase 1: setup, tenancy, repository layer, signup, storefront, theme editor, basic inventory, sample data. Phase 2: CSV import/export, suppliers and purchase orders, website checkout (cash on delivery) and in-store POS, order statuses, customers, reports with background exports.

## Layout

| Path | What |
| --- | --- |
| `apps/api` | Express 5 + Mongoose REST API (`/api/v1`) |
| `apps/web-store` | Public storefront on `<store>.<domain>`; platform landing + signup on the root domain |
| `apps/dashboard` | Store owner dashboard, served at `<store>.<domain>/admin` |
| `apps/platform-admin` | Platform owner's admin, served at `admin.<domain>` (separate login realm) |
| `packages/shared` | Zod schemas, theme logic, money helpers (used by API and frontends) |
| `packages/ui` | Shared React components and the seasonal effect canvas |

## Run locally

Requires Node 20+ and pnpm 10.

```bash
pnpm install
cp .env.example apps/api/.env      # then set STORE_JWT_SECRET
docker compose up -d               # MongoDB (replica set, needed for transactions) + Redis
pnpm seed                          # two sample stores: demo, second
pnpm dev                           # API :4000, storefront :5173, dashboard :5174, platform admin :5175
```

Open http://demo.localhost:5173 (the storefront) and http://demo.localhost:5173/admin. Log in with `owner@demo.test` / `demo-password-1` (Growth plan; `owner@second.test` is on Starter). Signup is at http://localhost:5173. The platform admin is http://admin.localhost:5175 with `admin@platform.test` / `admin-password-1`.

Create a real platform admin with `ADMIN_PASSWORD='…' pnpm --filter @platform/api admin:create -- you@example.com "Your Name"` (without `ADMIN_PASSWORD` a password is generated and printed).

Windows with a local MongoDB service already on port 27017? It takes `127.0.0.1:27017` before Docker does, and transactions then fail with "Transaction numbers are only allowed on a replica set member". Stop that service, or use `mongodb://[::1]:27017/platform?replicaSet=rs0&directConnection=true` in `MONGO_URL` to reach the Docker one.

No Docker? Run `pnpm --filter @platform/api db:memory`, copy the `MONGO_URL` it prints into `apps/api/.env` and leave `REDIS_URL` unset. Data is lost when the process stops.

Other API scripts (`pnpm --filter @platform/api <script>`): `backup:run`, `backup:restore -- <subdomain> [file] --yes`, `mysql:schema`, `mysql:migrate`, `perf`.

Tests: `pnpm test` (uses an in-memory MongoDB; covers tenant isolation, stock concurrency, concurrent last-unit sales and purchase-order receipts, idempotency, order expiry, roles, refresh-token reuse, theme rules, reports).

End-to-end tests: `pnpm e2e` drives the real apps in a browser against the Docker MongoDB and Redis. It covers signup, checkout with cash on delivery, bank transfer (staff press Payment received) and eSewa, the theme editor, and a platform admin suspending and reactivating a store.
- Uses the running `pnpm dev` servers, or starts them itself.
- Each run prepares a test admin (`e2e-admin@platform.test`), clears the signup and admin-login rate limits, and creates fresh `e2e-*` stores in the development database (the previous run's are deleted). Never point it at production; the prepare script refuses to run there.
- eSewa's page is stood in for (its sandbox has a captcha); the test checks the signed request we send and the cancel-and-retry path.
- Khalti is checked server to server, so the suite runs a small stand-in for Khalti's API on port 4010 (`e2e/khalti-mock.ts`). The API must send Khalti calls there: put `KHALTI_BASE_URL=http://127.0.0.1:4010/api/v2` in `apps/api/.env` and restart the API. (If Playwright starts the API itself, it sets this.) Without it the Khalti test is skipped and says why.
- Each run first deletes the previous run's `e2e-*` stores, so only the latest run's stores stay for looking at failures. `pnpm --filter @platform/api e2e:cleanup` deletes them all; extra subdomains can be passed as arguments.
- Browser: set `E2E_BROWSER_CHANNEL=msedge` (or `chrome`) to use an installed browser, or install Playwright's Chromium once with `pnpm --filter @platform/e2e exec playwright install chromium`.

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
| `ORDER_EXPIRY_MINUTES` | `60` | Unpaid eSewa/Khalti website orders are cancelled and restocked after this long (the gateway is asked once more first). Cash-on-delivery orders never expire |
| `BANK_TRANSFER_EXPIRY_HOURS` | `48` | Unpaid bank-transfer website orders are cancelled and restocked after this long |
| `PLATFORM_JWT_SECRET` | (required) | 32+ characters, different from `STORE_JWT_SECRET` |
| `ESEWA_PRODUCT_CODE`, `ESEWA_SECRET_KEY` | sandbox outside production | Production: also set `ESEWA_FORM_URL` and `ESEWA_STATUS_URL` to the live endpoints |
| `KHALTI_SECRET_KEY` | unset | Khalti is offered only when set; production: `KHALTI_BASE_URL=https://khalti.com/api/v2` |
| `BILLING_REMINDER_DAYS` | `3` | Invoice and reminder this many days before the period ends |
| `BILLING_READ_ONLY_DAYS` / `BILLING_SUSPEND_DAYS` | `7` / `14` | Days past due before read-only, then suspended |
| `DATA_RETENTION_DAYS` | `30` | Suspended or cancelled stores' data is deleted after this (invoices and payments are kept) |
| `RESEND_API_KEY`, `EMAIL_FROM` | unset | Unset: emails are logged, not sent |
| `TWO_FACTOR_KEY` | derived in dev | 32+ characters; encrypts two-step login secrets. Required in production |
| `UPLOAD_DIR` | `./data/uploads` | Product images on disk when `S3_BUCKET` is unset |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_URL` | unset | S3-compatible storage (S3, R2, MinIO) for images and backup copies |
| `MAX_UPLOAD_MB` | `5` | Largest image accepted |
| `BACKUP_DIR` / `BACKUP_KEEP_DAYS` / `BACKUP_HOUR_UTC` | `./data/backups` / `14` / `21` | Daily per-store backups ([docs/backups.md](docs/backups.md)) |
| `CUSTOM_DOMAIN_TARGET` | `stores.<ROOT_DOMAIN>` | Where owners point their domain's CNAME |
| `PLATFORM_LEGAL_NAME`, `PLATFORM_ADDRESS`, `PLATFORM_PAN` | empty | Seller details on membership invoices |
| `PLATFORM_VAT_REGISTERED` / `VAT_RATE` | `false` / `13` | When registered, invoices show VAT (prices include it) |
| `SENTRY_DSN` | unset | Error tracking |

Frontends read `VITE_ROOT_DOMAIN` and `VITE_PLATFORM_NAME` (defaults `localhost`, `Platform`).

## API endpoints

The machine-readable contract is [docs/openapi.json](docs/openapi.json) (OpenAPI 3.1). It is generated from the routes: paths come from the router files, request bodies from the zod schema each route checks, plus auth and roles. `pnpm test` fails when a route changes without it; regenerate with `pnpm --filter api openapi`. The list below is the short human version.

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
| PATCH | `/api/v1/store` | owner | Name, about, contact, default language, business type, `storefront_layout` (gallery, shelf, catalogue, menu; `null` = from business type), `order_types` |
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
| POST | `/api/v1/storefront/orders` | visitors (10/hour/IP) | Checkout: `order_type` (delivery, takeaway, dine_in + `table`), optional `discount_code` (the birthday code), `payment_method` (cod, esewa, khalti, bank_transfer), a `note` per item; prices from the database; `Idempotency-Key`. COD orders start `new`; others `pending_payment`, and eSewa/Khalti return a `redirect` to the gateway |
| GET | `/api/v1/storefront/orders/:id` | visitors | The customer's own order (status, items, bank details while unpaid) |
| POST | `/api/v1/storefront/account/signup`, `/login`, `/logout`, `/forgot-password`, `/reset-password` | visitors (rate-limited) | Customer accounts: an httpOnly session cookie scoped to `/api/v1/storefront`. Signing up with an email the store already has sends a set-password link instead of opening the account |
| GET | `/api/v1/storefront/account` | logged-in customer (204 otherwise) | Name, email, recent orders, saved product ids (wishlist), and today's birthday greeting with the store's code when it applies |
| PUT, DELETE | `/api/v1/storefront/account/wishlist/:productId` | logged-in customer | Save or remove a product (up to 48). The saved products load with `GET /api/v1/storefront/products?ids=a,b` |
| POST | `/api/v1/storefront/orders/:id/verify`, `/pay` | visitors | Gateway return: confirmed server-to-server with the store's gateway before the order becomes `paid` / start a new payment attempt |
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
| GET | `/api/v1/plans` | anyone | Active plans for signup |
| GET | `/api/v1/store/plan` | store users | Plan, features, limits and usage |
| GET | `/api/v1/billing` | owner | Status, plan, usage, open invoice, invoices, payments, payment methods |
| POST | `/api/v1/billing/pay` | owner | `{ provider }`; returns where to send the payer (GET link or signed POST form) |
| POST | `/api/v1/billing/payments/:id/verify` | owner | `{ query }` from the provider's return; confirmed server-to-server |
| POST | `/api/v1/billing/plan`, `/cancel`, `/resume` | owner | Change plan/interval (refused below current usage); cancel at period end |
| GET | `/api/v1/billing/invoices/:id` | owner | Printable invoice |
| GET / POST / PATCH | `/api/v1/staff`, `/staff/:id` | owner | List, invite (returns a one-time link), change role, remove access |
| POST | `/api/v1/auth/accept-invite` | invited person | `{ token, password }` |
| GET / POST | `/api/v1/support` | owner, manager | Support requests |
| POST | `/api/v1/auth/forgot-password`, `/auth/reset-password` | store users (rate-limited) | Emailed one-time reset link; reset ends all sessions |
| POST | `/api/v1/auth/2fa/setup`, `/2fa/enable`, `/2fa/disable` | store users | Authenticator-app login codes and recovery codes |
| GET | `/api/v1/store/audit` | owner | Activity log |
| POST | `/api/v1/uploads` | owner, manager | Image body (JPEG/PNG/WebP/GIF); resized to WebP, counted against the plan's storage |
| GET / PUT / DELETE | `/api/v1/store/domain` | owner | Custom domain and the DNS records to add |
| POST | `/api/v1/store/domain/verify` | owner | Checks the TXT record |
| PUT | `/api/v1/billing/details` | owner | Buyer name, address and PAN for invoices |
| GET / PUT | `/api/v1/store/birthday` | owner | Birthday offer: `{ enabled, code, percent }` (1–50%). The code works only at checkout for the logged-in customer on their birthday, once a year, for accounts at least 30 days old; a cancelled order gives it back |
| GET / PUT | `/api/v1/store/checkout` | owner | Website payment options: COD, eSewa (merchant code + secret), Khalti (secret), bank details. Secrets are write-only and stored encrypted |

Platform admin API, only on `admin.<domain>`, with its own tokens (`Authorization: Bearer <admin token>`):

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/admin/v1/auth/login`, `/refresh`, `/logout`; GET `/auth/me` | Separate realm: own secret, issuer, sessions and cookie |
| GET | `/api/admin/v1/stores`, `/stores/:id` | All stores (status, plan, paid until, signup, last active) / detail with invoices and payments |
| POST | `/api/admin/v1/stores/:id/suspend`, `/reactivate`, `/delete` | Suspend (payment does not lift it), reactivate, schedule deletion (`{ confirm: subdomain }`) |
| GET / POST / PATCH | `/api/admin/v1/plans`, `/plans/:id` | Plans: prices, limits, features, archive |
| GET | `/api/admin/v1/revenue` | MRR, collected this month, new and cancelled stores, failed payments, overdue stores |
| GET / PATCH | `/api/admin/v1/support`, `/support/:id` | Support requests, close/reopen |
| GET / POST / PATCH / DELETE | `/api/admin/v1/theme-templates`, `/theme-templates/:id` | Starter themes for new stores (`{store}` = store name) |
| POST | `/api/admin/v1/auth/2fa/setup`, `/2fa/enable`, `/2fa/disable` | Admin two-step login |
| GET | `/api/admin/v1/audit` | Audit log across stores and admins |
| POST | `/api/admin/v1/stores/:id/reset-owner-2fa` | Turn off a locked-out owner's two-step login (audited) |

`GET /internal/tls-ask?domain=` answers the reverse proxy's on-demand TLS check; it is blocked from outside.

Errors are `{ "error": { "code", "message", "details"? } }` with stable codes (`VALIDATION_ERROR`, `ALREADY_EXISTS`, `INSUFFICIENT_STOCK`, `OUT_OF_STOCK`, `INVALID_TRANSITION`, `PLAN_LIMIT`, `FEATURE_NOT_IN_PLAN`, `STORE_READ_ONLY`, `STORE_SUSPENDED`, `INVALID_SIGNATURE`, `INVALID_STATUS`, `OVER_RECEIVE`, `THEME_IS_SELECTED`, `STORE_NOT_FOUND`, ...).

## Docs

- [Deployment](docs/deployment.md) and the [launch checklist](docs/launch-checklist.md)
- [Backups and restore](docs/backups.md)
- [Performance checks](docs/performance.md)
- [MongoDB → MySQL migration](docs/mysql-migration.md) and the [field mapping](docs/mysql-field-mapping.md)
- [Guide for store owners](docs/store-owner-guide.md)

## Design notes

- **Tenant isolation:** a Mongoose plugin throws on any tenant-collection query or aggregate without `store_id`; repositories inject it. Access tokens carry the store as their audience, so a token from one store is rejected on another's host.
- **MySQL later:** all Mongo code is in `apps/api/src/db.ts`. Routes see repositories and plain objects with string UUIDv7 ids and snake_case fields. Money is stored as integer paisa.
- **Stock:** quantity only changes through adjustments. The conditional `$inc` and the movement insert share a transaction, so stock can't go negative or drift.
- **Themes:** values are validated (hex colours, allow-listed fonts, enum effects), so a theme cannot inject code. Automatic mode picks the shortest scheduled window covering today, otherwise the selected theme.
- **Orders:** POS and website orders share one path. Each line's stock drops through the same conditional `$inc` inside one transaction, so two buyers can't both get the last unit and an order is all-or-nothing. Status changes are conditional updates from an allowed status, which is why a cancel or refund restocks exactly once. Order items keep price and cost snapshots, which the reports read.
- **Purchase orders:** receiving locks the PO row for the transaction and refuses a line that would pass the ordered quantity, so concurrent receipts can't over-count.
- **Jobs:** CSV imports, report exports and order expiry go through BullMQ when `REDIS_URL` is set (retries, survives restarts); otherwise they run in-process.
- **Billing:** plans, subscriptions, invoices and payments are platform collections, separate from store data. Gateways sit behind one provider interface (`apps/api/src/payments.ts`): eSewa signs the form and its callback (both verified), Khalti is confirmed by lookup, and every payment is confirmed server-to-server before it counts. Applying a payment is conditional updates inside one transaction, so duplicate callbacks apply it once; an amount mismatch fails it.
- **Store lifecycle:** a sweep every 15 minutes invoices ahead with a reminder, then moves an unpaid store trialing/active → past due → read-only (7 days) → suspended (14 days), and purges the data 30 days later. Each move is a conditional update, so concurrent sweeps are harmless. Paying reopens the store (unless the platform admin suspended it).
- **Plan limits:** checked inside the transaction that creates the row, after writing the store row, so concurrent creates at the limit serialize and cannot overshoot.
- **Platform admin:** a separate realm (secret, issuer, audience, sessions, cookie) served only on the reserved `admin` host, so no store credential can reach it.
