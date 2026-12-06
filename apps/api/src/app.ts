import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { hideCostFromStaff, requireAuth, resolveTenant } from './auth.js';
import { enforceStoreStatus } from './billing.js';
import { cache } from './cache.js';
import { config } from './config.js';
import { ping } from './db.js';
import { AppError, errorHandler, routeNotFound } from './errors.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { billingRouter } from './routes/billing.js';
import { customersRouter } from './routes/customers.js';
import { ordersRouter } from './routes/orders.js';
import { productsRouter, variantsRouter } from './routes/products.js';
import { purchaseOrdersRouter, suppliersRouter } from './routes/purchasing.js';
import { jobsRouter, reportsRouter } from './routes/reports.js';
import { signupRouter } from './routes/signup.js';
import { staffRouter } from './routes/staff.js';
import { storeRouter } from './routes/store.js';
import { storefrontRouter } from './routes/storefront.js';
import { supportRouter } from './routes/support.js';
import { themesRouter } from './routes/themes.js';
import { uploadsRouter } from './routes/uploads.js';
import { domainRouter, tlsAsk } from './routes/domain.js';
import { isLocalStorage } from './storage.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet());
  app.use(pinoHttp({
    level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
    genReqId: (req, res) => {
      const id = (req.headers['x-request-id'] as string)?.slice(0, 100) || randomUUID();
      res.setHeader('x-request-id', id);
      return id;
    },
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
  }));
  // Uploaded images on local disk (in production with S3 they are served from the bucket instead). File names are random and never reused.
  if (isLocalStorage) app.use('/uploads', express.static(config.UPLOAD_DIR, { immutable: true, maxAge: '365d', index: false, fallthrough: false }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // CSRF: a browser always sends Origin on cross-site writes, so a write must come from the host it is addressed to
  // (the store's subdomain, its custom domain, or admin.<domain>). Same-site requests and non-browser clients pass.
  // The API also sends no CORS headers, so other sites cannot read its responses, and session cookies are SameSite=Strict.
  app.use((req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.get('origin')) return next();
    let host = '';
    try { host = new URL(req.get('origin')!).host; } catch { /* "null" or malformed */ }
    if (host !== req.get('host')) throw new AppError(403, 'BAD_ORIGIN', 'This request did not come from this site');
    next();
  });

  app.get('/healthz', (_req, res) => void res.json({ ok: true }));
  app.get('/readyz', async (_req, res) => {
    const [mongo, redis] = await Promise.allSettled([ping(), cache.ping()]);
    const ok = mongo.status === 'fulfilled' && redis.status === 'fulfilled';
    res.status(ok ? 200 : 503).json({ ok, mongo: mongo.status === 'fulfilled', redis: redis.status === 'fulfilled' });
  });

  app.use('/internal/tls-ask', tlsAsk); // for the reverse proxy only; block /internal/ from outside (see deploy/Caddyfile)

  // Platform admin: its own host, path, tokens and cookie. Mounted before the tenant routes.
  app.use('/api/admin/v1', adminRouter);

  // Platform-level routes (root domain): no tenant.
  app.use('/api/v1', signupRouter);

  // Everything else belongs to the store named by the subdomain.
  const tenant = Router();
  tenant.use(resolveTenant);
  tenant.use('/storefront', storefrontRouter);
  tenant.use('/auth', authRouter);
  tenant.use(requireAuth);
  tenant.use(hideCostFromStaff);
  tenant.use(enforceStoreStatus);
  tenant.use('/store/domain', domainRouter);
  tenant.use('/store', storeRouter);
  tenant.use('/billing', billingRouter);
  tenant.use('/staff', staffRouter);
  tenant.use('/support', supportRouter);
  tenant.use('/products', productsRouter);
  tenant.use('/uploads', uploadsRouter);
  tenant.use('/variants', variantsRouter);
  tenant.use('/themes', themesRouter);
  tenant.use('/suppliers', suppliersRouter);
  tenant.use('/purchase-orders', purchaseOrdersRouter);
  tenant.use('/orders', ordersRouter);
  tenant.use('/customers', customersRouter);
  tenant.use('/reports', reportsRouter);
  tenant.use('/jobs', jobsRouter);
  app.use('/api/v1', tenant);

  app.use(routeNotFound);
  app.use(errorHandler);
  return app;
}
