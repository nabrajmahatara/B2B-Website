import { Redis } from 'ioredis';
import { config } from './config.js';

interface Cache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  /** Increment a counter that expires ttlSec after its first hit. */
  incr(key: string, ttlSec: number): Promise<number>;
  ping(): Promise<unknown>;
}

function redisCache(url: string): Cache {
  const r = new Redis(url, { maxRetriesPerRequest: 2 });
  return {
    get: (k) => r.get(k),
    set: (k, v, ttl) => r.set(k, v, 'EX', ttl),
    del: (...k) => r.del(...k),
    async incr(k, ttl) {
      const [[, n]] = (await r.multi().incr(k).expire(k, ttl, 'NX').exec()) as [[null, number]];
      return n;
    },
    ping: () => r.ping(),
  };
}

// shortcut: in-process cache when REDIS_URL is unset (tests, quick local runs). Not shared across instances,
// so any deployment with more than one API process must set REDIS_URL.
function memoryCache(): Cache {
  const m = new Map<string, { v: string; exp: number }>();
  const live = (k: string) => { const e = m.get(k); if (e && e.exp < Date.now()) m.delete(k); return m.get(k); };
  return {
    get: async (k) => live(k)?.v ?? null,
    set: async (k, v, ttl) => m.set(k, { v, exp: Date.now() + ttl * 1000 }),
    del: async (...k) => k.forEach((x) => m.delete(x)),
    async incr(k, ttl) {
      const e = live(k) ?? { v: '0', exp: Date.now() + ttl * 1000 };
      e.v = String(Number(e.v) + 1); m.set(k, e);
      return Number(e.v);
    },
    ping: async () => 'PONG',
  };
}

export const cache: Cache = config.REDIS_URL ? redisCache(config.REDIS_URL) : memoryCache();
