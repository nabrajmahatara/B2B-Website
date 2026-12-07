# Launch checklist

Work through this list before the first real store signs up. Each line is a thing to check, not a thing to build.

## Infrastructure

- [ ] DNS: `ROOT_DOMAIN`, `*.ROOT_DOMAIN` and `stores.ROOT_DOMAIN` point at the server ([deployment.md](deployment.md))
- [ ] MongoDB is a replica set (Atlas M10+ or 3 members), reachable only from the server, with backups on
- [ ] Redis is running (the compose file starts it with append-only persistence)
- [ ] `https://ROOT_DOMAIN`, `https://admin.ROOT_DOMAIN` and a store subdomain all load with valid certificates
- [ ] `https://ROOT_DOMAIN/internal/tls-ask?domain=x` returns 404 from outside
- [ ] `/readyz` reports `mongo: true, redis: true`
- [ ] Firewall: only ports 80 and 443 are open (plus SSH from your IP)

## Secrets and configuration

- [ ] `STORE_JWT_SECRET`, `PLATFORM_JWT_SECRET` and `TWO_FACTOR_KEY`: each 32+ random characters, all different, stored only in `deploy/.env`
- [ ] `NODE_ENV=production` (the compose file sets it), so the sandbox payment defaults and the test-payment option are off
- [ ] Live eSewa keys plus `ESEWA_FORM_URL`/`ESEWA_STATUS_URL`; live `KHALTI_SECRET_KEY` plus `KHALTI_BASE_URL`
- [ ] One real payment of the smallest plan through each gateway, then a refund made in the gateway's merchant panel
- [ ] `RESEND_API_KEY` and `EMAIL_FROM` on a verified domain (with SPF and DKIM); password-reset email arrives and is not in spam
- [ ] `PLATFORM_LEGAL_NAME`, `PLATFORM_ADDRESS`, `PLATFORM_PAN`; `PLATFORM_VAT_REGISTERED=true` only once VAT-registered. Check one invoice against the tax rules with an accountant.
- [ ] `SENTRY_DSN` set; trigger a test error and see it arrive

## Accounts

- [ ] Your platform admin was created with `admin:create`, and two-step login is turned on for it
- [ ] Seed/demo stores and demo accounts are **not** in the production database (never run `pnpm seed` there)
- [ ] Plans and prices in the platform admin are the real ones; starter theme templates look right

## Data safety

- [ ] `pnpm backup:run` writes a folder; with `S3_BUCKET` set it appears in the bucket
- [ ] S3 lifecycle rule on `backups/` is set ([backups.md](backups.md))
- [ ] Restore one store from a backup into a staging copy and open it
- [ ] Atlas point-in-time restore (or `mongorestore`) tried once on a scratch cluster
- [ ] Product images are on S3 (`S3_BUCKET`), or the `api-data` volume is backed up off the server

## Checks

- [ ] `pnpm test` and `pnpm typecheck` pass on the commit you deploy
- [ ] `pnpm --filter @platform/api perf` against staging: no oversold stock, latency acceptable ([performance.md](performance.md))
- [ ] Sign up a new store end to end: signup → add product with photo → website order → confirm → deliver → report shows it
- [ ] The owner dashboard works on a phone (Sell, Orders, Inventory)
- [ ] Custom domain: connect one real domain, verify it and load it over HTTPS
- [ ] Late payment: set a test store's period end in the past and watch it go read-only, then pay to reopen it

## Legal and support

- [ ] Terms of service and privacy policy are published and linked from signup
- [ ] Data retention (30 days after suspension) is stated in the terms
- [ ] Someone reads support requests every day; there is a phone number or email for urgent problems
- [ ] Store owners get [store-owner-guide.md](store-owner-guide.md) (or a page made from it)
