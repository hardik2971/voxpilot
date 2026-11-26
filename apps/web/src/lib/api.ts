/**
 * API client. Access tokens live in memory only; the refresh token is an HttpOnly cookie.
 * On 401 the client performs a single-flight refresh and retries once.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const API_BASE = '/api/v1';

let accessToken: string | null = null;
let supportGrantId: string | null = (() => {
  try {
    return sessionStorage.getItem('vp_support_grant');
  } catch {
    return null;
  }
})();
let refreshPromise: Promise<boolean> | null = null;
let onSessionRefreshed: ((session: any) => void) | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAccessToken(t: string | null) {
  accessToken = t;
}
export function getAccessToken() {
  return accessToken;
}
export function setSupportGrant(id: string | null) {
  supportGrantId = id;
  try {
    if (id) sessionStorage.setItem('vp_support_grant', id);
    else sessionStorage.removeItem('vp_support_grant');
  } catch {
    /* storage unavailable */
  }
}
export function getSupportGrant() {
  return supportGrantId;
}
export function bindSessionHandlers(h: { refreshed: (s: any) => void; unauthorized: () => void }) {
  onSessionRefreshed = h.refreshed;
  onUnauthorized = h.unauthorized;
}

let inflightRefresh: Promise<any | null> | null = null;

/** Single-flight: concurrent callers (StrictMode, parallel 401s) share one rotation request. */
export function refreshSession(tenantId?: string | null): Promise<any | null> {
  if (inflightRefresh) return inflightRefresh;
  inflightRefresh = (async () => {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'voxpilot' },
      body: JSON.stringify(tenantId ? { tenantId } : {}),
    });
    if (!res.ok) return null;
    const session = await res.json();
    accessToken = session.accessToken;
    onSessionRefreshed?.(session);
    return session;
  })().finally(() => {
    inflightRefresh = null;
  });
  return inflightRefresh;
}

async function tryRefresh(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = refreshSession()
      .then((s) => !!s)
      .catch(() => false)
      .finally(() => setTimeout(() => (refreshPromise = null), 0));
  }
  return refreshPromise;
}

type Query = Record<string, string | number | boolean | null | undefined>;

export function qs(params?: Query) {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

async function request<T>(method: string, path: string, body?: unknown, opts: { query?: Query; raw?: boolean; headers?: Record<string, string>; retry?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'voxpilot', ...(opts.headers ?? {}) };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (supportGrantId) headers['x-support-grant'] = supportGrantId;
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) headers['content-type'] = 'application/json';
  const res = await fetch(`${API_BASE}${path}${qs(opts.query)}`, {
    method,
    headers,
    credentials: 'include',
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
  });
  if (res.status === 401 && opts.retry !== false && !path.startsWith('/auth/login') && !path.startsWith('/auth/refresh')) {
    if (await tryRefresh()) return request<T>(method, path, body, { ...opts, retry: false });
    onUnauthorized?.();
  }
  if (opts.raw) {
    if (!res.ok) throw new ApiError(res.status, 'error', `Request failed (${res.status})`);
    return res as unknown as T;
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? `Request failed (${res.status})`, e.details);
  }
  return data as T;
}

export const api = {
  get: <T = any>(path: string, query?: Query) => request<T>('GET', path, undefined, { query }),
  post: <T = any>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>('POST', path, body ?? {}, { headers }),
  patch: <T = any>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  put: <T = any>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  delete: <T = any>(path: string) => request<T>('DELETE', path),
  upload: <T = any>(path: string, form: FormData) => request<T>('POST', path, form),
  /** POST that returns a binary/audio response (Response object). */
  raw: (method: string, path: string, body?: unknown) => request<Response>(method, path, body, { raw: true }),
  /** Authenticated file download (CSV exports). */
  async download(path: string, query: Query | undefined, filename: string) {
    const res = await request<Response>('GET', path, undefined, { query, raw: true });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}
