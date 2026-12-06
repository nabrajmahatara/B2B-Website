// TOTP two-factor login (RFC 6238: 30-second steps, 6 digits, SHA-1, as every authenticator app expects).
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { config } from './config.js';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return bits ? out + B32[(value << (5 - bits)) & 31] : out;
}
export function base32Decode(s: string) {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of s.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('Invalid base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function hotp(secret: Buffer, counter: number) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
export const step = (now = Date.now()) => Math.floor(now / 30_000);

/** The matching time step (allowing one step of clock drift each way), or null. */
export function verifyTotp(secretB32: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretB32);
  for (const d of [0, -1, 1]) {
    const s = step(now) + d;
    if (timingSafeEqual(Buffer.from(hotp(secret, s)), Buffer.from(code))) return s;
  }
  return null;
}

// Secrets are encrypted at rest (AES-256-GCM) so a database dump alone cannot generate codes.
const key = createHash('sha256').update(config.TWO_FACTOR_KEY ?? `2fa:${config.STORE_JWT_SECRET}`).digest();
export function encryptSecret(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}
export function decryptSecret(blob: string) {
  const [iv, tag, enc] = blob.split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

export async function newSecret(label: string, issuer: string) {
  const secret = base32Encode(randomBytes(20));
  const url = `otpauth://totp/${encodeURIComponent(`${issuer}:${label}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  return { secret, otpauth_url: url, qr_svg: await QRCode.toString(url, { type: 'svg', margin: 1 }) };
}

/** Ten one-time recovery codes, shown once; only their hashes are stored. */
export function recoveryCodes() {
  const codes = Array.from({ length: 10 }, () => base32Encode(randomBytes(6)).slice(0, 10).replace(/(.{5})/, '$1-'));
  return { codes, hashes: codes.map(hashRecovery) };
}
export const hashRecovery = (code: string) => createHash('sha256').update(code.toUpperCase().replace(/[^A-Z2-7]/g, '')).digest('hex');

/**
 * The second step of a login for an account with two-factor on. `code` is a 6-digit TOTP code or a recovery code.
 * claim() records the TOTP step atomically (so a code works once); useRecovery() removes a recovery code atomically.
 */
export async function checkSecondFactor(
  account: { totp_secret_enc?: string },
  code: string | undefined,
  claim: (step: number) => Promise<boolean>,
  useRecovery: (hash: string) => Promise<boolean>,
): Promise<'ok' | 'recovery' | 'required' | 'invalid'> {
  if (!code) return 'required';
  const clean = code.replace(/\s/g, '');
  if (/^\d{6}$/.test(clean)) {
    const s = verifyTotp(decryptSecret(account.totp_secret_enc!), clean);
    return s !== null && (await claim(s)) ? 'ok' : 'invalid';
  }
  return (await useRecovery(hashRecovery(clean))) ? 'recovery' : 'invalid';
}
