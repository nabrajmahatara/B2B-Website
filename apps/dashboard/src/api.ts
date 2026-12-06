export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string>) { super(message); }
}

export type User = { id: string; name: string; email: string; role: 'owner' | 'manager' | 'staff' };
export type Store = {
  id: string; name: string; subdomain: string; status: string; trial_ends_at: string; currency: string; timezone: string;
  default_locale: 'en' | 'ne'; about: string; contact: { email: string; phone: string; address: string };
};
export type Session = { access_token: string; user: User; store: Store };

// The access token lives only in memory; the refresh token is an httpOnly cookie the page cannot read.
let token: string | null = null;
let refreshing: Promise<Session | null> | null = null;
let onExpired = () => {};
export const setOnExpired = (fn: () => void) => { onExpired = fn; };
export const setToken = (t: string | null) => { token = t; };

/** One refresh at a time: parallel 401s share it, so the rotating refresh token is never used twice. */
export function refresh(): Promise<Session | null> {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST' })
    .then((r) => (r.ok ? (r.json() as Promise<Session>) : null))
    .catch(() => null)
    .then((s) => { token = s?.access_token ?? null; return s; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...init.headers },
  });
  if (res.status === 401 && retry && !path.startsWith('/auth/')) {
    if (await refresh()) return api<T>(path, init, false);
    onExpired();
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error?.code ?? 'UNKNOWN', body.error?.message ?? 'Request failed', body.error?.details?.fields);
  return body as T;
}
export const send = <T>(method: string, path: string, body?: unknown, headers?: Record<string, string>) =>
  api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers });

/** Downloads an authenticated file (CSV exports) and saves it with the server's filename. */
export async function download(path: string, retry = true): Promise<void> {
  const res = await fetch(`/api/v1${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (res.status === 401 && retry && (await refresh())) return download(path, false);
  if (!res.ok) throw new ApiError(res.status, 'DOWNLOAD_FAILED', 'Could not download the file');
  const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'export.csv';
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export type Job = { id: string; type: string; status: 'queued' | 'running' | 'done' | 'failed'; summary?: Record<string, unknown>; error?: string; has_output?: boolean; created_at: string };
