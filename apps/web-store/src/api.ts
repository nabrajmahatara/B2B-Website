export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string>) { super(message); }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/v1${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error?.code ?? 'UNKNOWN', body.error?.message ?? 'Request failed', body.error?.details?.fields);
  return body as T;
}

export const ROOT_DOMAIN = import.meta.env.VITE_ROOT_DOMAIN ?? 'localhost';
export const PLATFORM_NAME = import.meta.env.VITE_PLATFORM_NAME ?? 'Platform';
