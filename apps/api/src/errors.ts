import * as Sentry from '@sentry/node';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z, type ZodType } from 'zod';

/** An expected failure with a stable machine-readable code the frontends switch on. */
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);

/** The OpenAPI test sets this to learn which schema checks each request body (test/openapi.test.ts). */
export const schemaProbe: { seen?: (schema: ZodType, data: unknown) => void } = {};

export function parse<S extends ZodType>(schema: S, data: unknown): z.infer<S> {
  schemaProbe.seen?.(schema, data);
  const r = schema.safeParse(data);
  if (!r.success) {
    const fields = Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || '_', i.message]));
    throw new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid', { fields });
  }
  return r.data;
}

export const routeNotFound: RequestHandler = (_req, _res, next) => next(new AppError(404, 'ROUTE_NOT_FOUND', 'No such endpoint'));

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err?.code === 11000) {
    // Unique index violation: tell the caller which field, never the raw driver message.
    const field = Object.keys(err.keyPattern ?? {}).filter((k) => k !== 'store_id')[0] ?? 'value';
    res.status(409).json({ error: { code: 'ALREADY_EXISTS', message: `That ${field} is already in use`, details: { fields: { [field]: 'Already in use' } } } });
    return;
  }
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    res.status(err.status ?? 400).json({ error: { code: 'BAD_REQUEST', message: 'Malformed or oversized request body' } });
    return;
  }
  if (err?.status >= 400 && err.status < 500) { // http-errors from middleware, e.g. express.static's 404 for a missing file
    res.status(err.status).json({ error: { code: err.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', message: err.status === 404 ? 'Not found' : 'Bad request' } });
    return;
  }
  req.log?.error({ err }, 'unhandled error');
  Sentry.captureException(err, { tags: { request_id: String(req.id ?? '') } }); // a no-op unless SENTRY_DSN is set
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
};
