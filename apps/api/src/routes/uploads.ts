// Image uploads: checked, resized and re-encoded here, so what we store is always a small, metadata-free WebP.
import { randomUUID as uuid } from 'node:crypto';
import express, { Router, type Request } from 'express';
import sharp from 'sharp';
import { limit, requireRole } from '../auth.js';
import { limitError, planFor } from '../billing.js';
import { config } from '../config.js';
import { stores } from '../db.js';
import { AppError } from '../errors.js';
import { storage } from '../storage.js';

export const uploadsRouter = Router();
const MAX_SIDE = 1200;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

uploadsRouter.post('/', requireRole('owner', 'manager'),
  express.raw({ type: TYPES, limit: `${config.MAX_UPLOAD_MB}mb` }),
  async (req, res) => {
    const store = req.store!;
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AppError(415, 'UNSUPPORTED_TYPE', 'Upload a JPEG, PNG or WebP image');
    await limit(`upload:${store.id}`, 200, 3600);
    // The Content-Type header is only a claim: check the decoded format too (an SVG or a renamed file is refused).
    const format = await sharp(req.body).metadata().then((m) => m.format, () => undefined);
    if (!format || !['jpeg', 'png', 'webp'].includes(format)) throw new AppError(415, 'UNSUPPORTED_TYPE', 'Upload a JPEG, PNG or WebP image');
    const out = await sharp(req.body, { limitInputPixels: 50_000_000 })
      .rotate() // apply the camera's orientation before the EXIF data (and its GPS position) is dropped
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()
      .catch(() => { throw new AppError(400, 'INVALID_IMAGE', 'That image could not be read'); });

    const { plan } = await planFor(store.id);
    const maxMb = plan.limits.storage_mb;
    // Reserve the bytes first (atomic, refuses past the limit), then store; give them back if storing fails.
    if (!(await stores.addStorage(store.id, out.length, maxMb === null ? null : maxMb * 1024 * 1024))) {
      const used = Math.ceil(((await stores.byId(store.id))?.storage_bytes ?? 0) / 1024 / 1024);
      throw limitError(plan, 'storage_mb', used, maxMb!);
    }
    const key = `stores/${store.id}/${uuid()}.webp`;
    try {
      await storage.put(key, out, 'image/webp');
    } catch (err) {
      await stores.addStorage(store.id, -out.length, null);
      throw err;
    }
    const meta = await sharp(out).metadata();
    res.status(201).json({ url: storage.url(key), bytes: out.length, width: meta.width, height: meta.height });
  });

/** Refuses image URLs that point at another store's uploads. */
export function assertOwnImages(req: Request, urls: string[] = []) {
  for (const url of urls) {
    const key = storage.keyOf(url);
    if (key && !key.startsWith(`stores/${req.store!.id}/`)) throw new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid', { fields: { images: 'That image belongs to another store' } });
  }
}

/** Deletes this store's uploaded images that no product uses any more, and frees their storage. */
export async function releaseImages(req: Request, urls: string[]) {
  for (const url of urls) {
    const key = storage.keyOf(url);
    if (!key?.startsWith(`stores/${req.store!.id}/`) || (await req.repos!.products.usesImage(url))) continue;
    try {
      const bytes = await storage.remove(key);
      if (bytes) await stores.addStorage(req.store!.id, -bytes, null);
    } catch (err) {
      req.log.warn({ err, key }, 'could not delete image'); // the product is saved; a leftover file only costs space
    }
  }
}
