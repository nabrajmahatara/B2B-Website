# Deployment

One server runs three containers: **web** (Caddy: HTTPS and the built frontends), **api** (Express, background jobs, daily backups) and **redis**. MongoDB runs outside them, on MongoDB Atlas or your own replica set, because it holds the data that matters most.

```
browser ──https──> Caddy (web) ──/api, /uploads──> api:4000 ──> MongoDB (Atlas), Redis
                     └── files from /srv/web-store, /srv/dashboard (/admin), /srv/platform-admin (admin.<domain>)
```

## 1. DNS

Point these at the server's IP (example: `ROOT_DOMAIN=example.com`):

| Record | Name | Value |
| --- | --- | --- |
| A (and AAAA if you have IPv6) | `example.com` | server IP |
| A | `*.example.com` | server IP (every store subdomain, plus `admin`) |
| CNAME | `stores.example.com` | `example.com` (custom domains point here; see `CUSTOM_DOMAIN_TARGET`) |

## 2. MongoDB

Create an Atlas cluster (M10 or larger for continuous backups) or a 3-member replica set. Transactions need a replica set, so a standalone server will not work. Put the connection string in `MONGO_URL`. Allow only the server's IP to connect.

## 3. Configure

```bash
git clone https://github.com/nabrajmahatara/B2B-Website && cd B2B-Website
cp .env.example deploy/.env      # then edit deploy/.env
```

In `deploy/.env`, set at least `MONGO_URL`, `ROOT_DOMAIN`, `PLATFORM_NAME`, `ACME_EMAIL` (for Let's Encrypt), `STORE_JWT_SECRET`, `PLATFORM_JWT_SECRET` and `TWO_FACTOR_KEY`. Each of the three secrets must be 32+ random characters and different from the others. The compose file sets `REDIS_URL`, `TRUST_PROXY`, `UPLOAD_DIR` and `BACKUP_DIR` for you. Also set the live payment keys, `RESEND_API_KEY`/`EMAIL_FROM`, `PLATFORM_LEGAL_NAME`/`PLATFORM_ADDRESS`/`PLATFORM_PAN` and `SENTRY_DSN`. For images and backups that outlive the server, set `S3_*`.

## 4. Start

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.prod.yml exec api pnpm admin:create -- you@example.com "Your Name"
```

Check `https://example.com`, `https://admin.example.com` and `https://example.com/healthz`.

## How HTTPS works

Caddy gets a certificate for each host the first time someone visits it (on-demand TLS). Before it asks Let's Encrypt, it calls the API's `/internal/tls-ask`, which approves only the root domain, `admin`/`www`, existing store subdomains and verified custom domains. Strangers therefore cannot make it request certificates for random names. `/internal/*` returns 404 from outside.

Let's Encrypt allows 50 new certificates per week for each registered domain. Past a few hundred stores, switch `*.example.com` to one wildcard certificate: build Caddy with your DNS provider's plugin and add `tls { dns <provider> <token> }` to a `*.{$ROOT_DOMAIN}` site block. Custom domains stay on demand.

## Updating

```bash
git pull
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env up -d --build
```

The API creates its indexes at start-up. While the new API container starts, in-flight requests may fail for a few seconds. For zero-downtime updates, run two API containers behind Caddy (`reverse_proxy api-1:4000 api-2:4000`) and restart them one at a time. Redis must be shared, which it already is.

## Data on the server

The `api-data` volume holds `/data/uploads` (product images, unless `S3_BUCKET` is set) and `/data/backups`. `caddy-data` holds the certificates. If you do not use S3, back up `api-data` off the server. See [backups.md](backups.md).
