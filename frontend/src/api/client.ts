const cleanBase = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/i, '')
    .replace(/^api$/i, '');
};

const configuredApiUrl = cleanBase(import.meta.env.VITE_API_URL);
const renderApiUrl = cleanBase(import.meta.env.VITE_RENDER_API_URL);
const isVercel =
  Boolean(import.meta.env.VERCEL) ||
  (typeof window !== 'undefined' && window.location.hostname.endsWith('.vercel.app'));

export const API_URL = configuredApiUrl || (isVercel ? '/api' : renderApiUrl || '/api');
export const FALLBACK_API_URL = renderApiUrl && renderApiUrl !== API_URL ? renderApiUrl : '';

const TOKEN_KEY = 'tipkick_token';
const CACHE_KEY = 'tipkick_api_cache_v1';
const MAX_RETRIES = 4;
const BASE_DELAY_MS = 400;
const REQUEST_TIMEOUT_MS = 12_000;
const CACHEABLE_GET = /^\/api\/(predictions(\/stats|\/history)?|plans|settings)(\?|$)/;

type CacheEntry = { at: number; data: unknown };
type CacheStore = Record<string, CacheEntry>;

const memoryCache = new Map<string, CacheEntry>();
const fallbackListeners = new Set<() => void>();
let lastFallbackAt = 0;

export function onConnectivityFallback(listener: () => void): () => void {
  fallbackListeners.add(listener);
  return () => fallbackListeners.delete(listener);
}

export function isUsingCachedData(): boolean {
  return lastFallbackAt > 0 && Date.now() - lastFallbackAt < 5 * 60 * 1000;
}

function notifyFallback(): void {
  lastFallbackAt = Date.now();
  fallbackListeners.forEach((listener) => listener());
}

function readCacheStore(): CacheStore {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CacheStore) : {};
  } catch {
    return {};
  }
}

function writeCacheStore(store: CacheStore): void {
  try {
    const keys = Object.keys(store);
    if (keys.length > 16) {
      keys
        .sort((a, b) => (store[a]?.at ?? 0) - (store[b]?.at ?? 0))
        .slice(0, keys.length - 16)
        .forEach((key) => delete store[key]);
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(store));
  } catch {
    // Storage full or disabled; in-memory cache still works.
  }
}

export function saveApiCache<T>(path: string, data: T): void {
  if (!CACHEABLE_GET.test(path) || data === undefined) return;
  const entry: CacheEntry = { at: Date.now(), data };
  memoryCache.set(path, entry);
  const store = readCacheStore();
  store[path] = entry;
  writeCacheStore(store);
}

export function loadApiCache<T>(path: string): T | null {
  const entry = memoryCache.get(path) ?? readCacheStore()[path];
  return entry ? (entry.data as T) : null;
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

const NETWORK_MESSAGE = 'Connection is unstable. Retrying and showing the latest available updates.';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function fetchOnce(
  base: string,
  path: string,
  init: RequestInit,
  headers: Headers
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(`${base}${path}`, { ...init, headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRetry(
  base: string,
  path: string,
  init: RequestInit,
  headers: Headers,
  retries: number
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchOnce(base, path, init, headers);
      if (!retryableStatus(response.status) || attempt === retries) {
        return response;
      }
      const retryAfter = Number(response.headers.get('Retry-After'));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 4000)
        : BASE_DELAY_MS * 2 ** attempt + Math.floor(Math.random() * 150);
      await sleep(delay);
    } catch (error) {
      lastError = error;
      if (attempt === retries) break;
      await sleep(BASE_DELAY_MS * 2 ** attempt + Math.floor(Math.random() * 150));
    }
  }
  throw lastError instanceof Error
    ? new ApiError(NETWORK_MESSAGE, 0)
    : new ApiError(NETWORK_MESSAGE, 0);
}

interface RequestOptions {
  retries?: number;
  useCacheFallback?: boolean;
}

async function request<T>(path: string, init: RequestInit = {}, options: RequestOptions = {}): Promise<T> {
  const isGet = !init.method || init.method === 'GET';
  const allowCache = isGet && options.useCacheFallback !== false && CACHEABLE_GET.test(path);
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const isFormData = init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const retries = options.retries ?? MAX_RETRIES;
  const bases = [API_URL, ...(FALLBACK_API_URL ? [FALLBACK_API_URL] : [])];
  let response: Response | undefined;
  let lastError: unknown;

  for (const base of bases) {
    try {
      response = await fetchWithRetry(base, path, init, headers, retries);
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (!response) {
    if (allowCache) {
      const cached = loadApiCache<T>(path);
      if (cached !== null) {
        notifyFallback();
        return cached;
      }
    }
    throw lastError instanceof ApiError
      ? lastError
      : new ApiError('Connection is unstable. Please try again shortly.', 0);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  const data = text ? safeJson(text) : undefined;

  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String(data.error)
        : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, data);
  }

  if (allowCache) saveApiCache(path, data);
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>(path, undefined, options),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: 'PATCH',
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: 'PUT',
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  postForm: <T>(path: string, form: FormData) =>
    request<T>(path, { method: 'POST', body: form }),
};

/** Auth-protected receipt URL (owner/admin). Token passed as query for tab navigation. */
export function receiptUrl(paymentId: string, hasReceipt: string | null | undefined): string | null {
  if (!hasReceipt) return null;
  const token = getToken();
  const base = `${API_URL}/api/payments/${encodeURIComponent(paymentId)}/receipt`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}
