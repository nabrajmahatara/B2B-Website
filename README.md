# B2B-Website: multi-tenant store platform

Store businesses get a website at `storename.<domain>`, an inventory system, and a theme editor. One codebase, one database; every tenant row carries `store_id`.

**Status: Phase 1** (setup, tenancy, repository layer, signup, storefront, theme editor, basic inventory, sample data).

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

Tests: `pnpm test` (uses an in-memory MongoDB; covers tenant isolation, stock concurrency, idempotency, roles, refresh-token reuse, theme rules).

## Environment (`apps/api/.env`)

| Variable | Default | Notes |
| --- | --- | --- |
| `MONGO_URL` | (required) | Must point at a replica set |
| `REDIS_URL` | unset | Unset = in-process cache. Required with more than one API instance |
| `ROOT_DOMAIN` | `localhost` | Stores live at `<sub>.ROOT_DOMAIN` |
| `STORE_JWT_SECRET` | (required) | 32+ random characters |
| `PORT` | `4000` | |
| `TRUST_PROXY` | `0` | Set to `1` behind a reverse proxy |
| `PLATFORM_NAME` | `Platform` | |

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

Errors are `{ "error": { "code", "message", "details"? } }` with stable codes (`VALIDATION_ERROR`, `ALREADY_EXISTS`, `INSUFFICIENT_STOCK`, `THEME_IS_SELECTED`, `STORE_NOT_FOUND`, ...).

## Design notes

- **Tenant isolation:** a Mongoose plugin throws on any tenant-collection query or aggregate without `store_id`; repositories inject it. Access tokens carry the store as their audience, so a token from one store is rejected on another's host.
- **MySQL later:** all Mongo code is in `apps/api/src/db.ts`. Routes see repositories and plain objects with string UUIDv7 ids and snake_case fields. Money is stored as integer paisa.
- **Stock:** quantity only changes through adjustments. The conditional `$inc` and the movement insert share a transaction, so stock can't go negative or drift.
- **Themes:** values are validated (hex colours, allow-listed fonts, enum effects), so a theme cannot inject code. Automatic mode picks the shortest scheduled window covering today, otherwise the selected theme.
