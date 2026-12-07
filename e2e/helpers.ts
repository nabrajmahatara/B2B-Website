import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'e2e-owner-password';
export const ADMIN = { email: process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@platform.test', password: process.env.E2E_ADMIN_PASSWORD ?? 'e2e-admin-password' };
export const PLATFORM = 'http://localhost:5173';
export const ADMIN_SITE = 'http://admin.localhost:5175';
export const site = (subdomain: string) => `http://${subdomain}.localhost:5173`;

export type StoreState = { subdomain: string; email: string; name: string; products: { name: string; price: number }[] };
export type State = { shop: StoreState; held: StoreState };
export const STATE_FILE = new URL('./.state/stores.json', import.meta.url);
export const state = (): State => JSON.parse(readFileSync(STATE_FILE, 'utf8'));

/**
 * Calls the API directly with a store's Host header (Node does not resolve *.localhost the way browsers do).
 * Non-browser requests carry no Origin, which the API's cross-site check allows.
 */
export function api<T = any>(host: string, method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; body: T }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      // agent: false = a fresh connection each time; a pooled keep-alive socket the API already closed fails with ECONNRESET.
      host: '127.0.0.1', port: 4000, method, path: `/api/v1${path}`, agent: false,
      headers: { host, 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...(data && { 'content-length': Buffer.byteLength(data) }) },
    }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined }));
    });
    req.on('error', (e) => reject(new Error(`${method} ${host}${path}: ${e.message}`)));
    req.end(data);
  });
}

/** Logs the store owner into the dashboard. */
export async function ownerLogin(page: Page, s: StoreState) {
  await page.goto(`${site(s.subdomain)}/admin/login`);
  await page.getByLabel('Email').fill(s.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('Active products')).toBeVisible();
}
