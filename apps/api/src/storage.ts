// Uploaded files: S3-compatible storage (AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces) when S3_BUCKET is set,
// otherwise local disk served at /uploads. Keys always start with stores/<store id>/ so one store's files stay together.
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { config } from './config.js';

export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Deletes the object and returns its size in bytes (0 if it did not exist). */
  remove(key: string): Promise<number>;
  url(key: string): string;
  /** The key for a URL this storage handed out, or null for any other URL (e.g. an image hosted elsewhere). */
  keyOf(url: string): string | null;
}

const KEY = /^stores\/[\w-]+\/[\w-]+\.webp$/;

function localStorage(dir: string): Storage {
  const root = resolve(dir);
  const path = (key: string) => join(root, ...key.split('/'));
  return {
    async put(key, body) { await mkdir(dirname(path(key)), { recursive: true }); await writeFile(path(key), body); },
    async remove(key) {
      const size = await stat(path(key)).then((s) => s.size, () => 0);
      await rm(path(key), { force: true });
      return size;
    },
    url: (key) => `/uploads/${key}`,
    keyOf: (url) => { const k = url.startsWith('/uploads/') ? url.slice(9) : ''; return KEY.test(k) ? k : null; },
  };
}

function s3Storage(): Storage {
  const s3 = new S3Client({
    region: config.S3_REGION, endpoint: config.S3_ENDPOINT, forcePathStyle: !!config.S3_ENDPOINT,
    credentials: config.S3_ACCESS_KEY_ID ? { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY! } : undefined,
  });
  const Bucket = config.S3_BUCKET!;
  const base = (config.S3_PUBLIC_URL ?? `https://${Bucket}.s3.${config.S3_REGION}.amazonaws.com`).replace(/\/$/, '');
  return {
    async put(Key, Body, ContentType) {
      await s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentType, CacheControl: 'public, max-age=31536000, immutable' }));
    },
    async remove(Key) {
      const size = await s3.send(new HeadObjectCommand({ Bucket, Key })).then((h) => h.ContentLength ?? 0, () => 0);
      await s3.send(new DeleteObjectCommand({ Bucket, Key }));
      return size;
    },
    url: (key) => `${base}/${key}`,
    keyOf: (url) => { const k = url.startsWith(`${base}/`) ? url.slice(base.length + 1) : ''; return KEY.test(k) ? k : null; },
  };
}

export const storage: Storage = config.S3_BUCKET ? s3Storage() : localStorage(config.UPLOAD_DIR);
export const isLocalStorage = !config.S3_BUCKET;
