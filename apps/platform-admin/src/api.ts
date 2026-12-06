export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string>) { super(message); }
}
export type Admin = { id: string; name: string; email: string; two_factor?: boolean };
export type Session = { access_token: string; admin: Admin };

// Separate realm from the store dashboards: its own endpoints, token and refresh cookie.
let token: string | null = null;
let refreshing: Promise<Session | null> | null = null;
let onExpired = () => {};
export const setOnExpired = (fn: () => void) => { onExpired = fn; };
export const setToken = (t: string | null) => { token = t; };

export function refresh(): Promise<Session | null> {
  refreshing ??= fetch('/api/admin/v1/auth/refresh', { method: 'POST' })
    .then((r) => (r.ok ? (r.json() as Promise<Session>) : null))
    .catch(() => null)
    .then((s) => { token = s?.access_token ?? null; return s; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const res = await fetch(`/api/admin/v1${path}`, {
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
export const send = <T>(method: string, path: string, body?: unknown) => api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
export const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e ? 'Could not reach the server' : '');
