/**
 * Shared resilient HTTP primitive used by all external API calls
 * (ESPN, Football-Data.org, Groq). Enforces a strict 10s AbortController
 * timeout, automatic retries with exponential backoff, and returns a typed
 * result so an external outage never crashes the Node process.
 */

export interface HttpResult<T = unknown> {
  ok: boolean;
  status?: number;
  data?: T;
  text?: string;
  error?: string;
}

export const HTTP_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;
const BASE_BACKOFF_MS = 800;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isRetryable(status?: number, error?: string): boolean {
  if (status != null) {
    return status === 429 || status === 408 || status === 425 || status >= 500;
  }
  // Network/abort/timeout errors are retryable (error message present).
  return Boolean(error);
}

/**
 * Fetch a URL with a 10s AbortController timeout and retry/backoff on
 * retryable failures. Returns a result object; never throws.
 */
export async function fetchJsonWithRetry(
  url: string,
  init: RequestInit = {},
  options: { timeoutMs?: number; maxRetries?: number } = {}
): Promise<HttpResult<unknown>> {
  const timeoutMs = options.timeoutMs ?? HTTP_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? MAX_RETRIES;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal: AbortSignal = init.signal
      ? composeSignals(init.signal, controller.signal)
      : controller.signal;

    let response: Response | null = null;
    try {
      response = await fetch(url, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(init.headers ? (init.headers as Record<string, string>) : {}),
        },
        // Fast abort wins; internal timeout aborts controller regardless.
        signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const message = (err as Error)?.name === 'AbortError' ? 'timeout' : (err as Error)?.message ?? 'network error';
      if (attempt < maxRetries && isRetryable(undefined, message)) {
        await sleep(BASE_BACKOFF_MS * 2 ** attempt);
        continue;
      }
      return { ok: false, error: message };
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // keep data null for non-JSON bodies
    }

    if (response.ok) {
      return { ok: true, status: response.status, data, text };
    }

    if (attempt < maxRetries && isRetryable(response.status)) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const delay =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : BASE_BACKOFF_MS * 2 ** attempt;
      await sleep(Math.min(delay, 5000));
      continue;
    }

    return { ok: false, status: response.status, text, error: `HTTP ${response.status}` };
  }

  return { ok: false, error: 'HTTP request failed after retries' };
}

function composeSignals(external: AbortSignal, internal: AbortSignal): AbortSignal {
  const controller = new AbortController();
  if (external.aborted || internal.aborted) {
    controller.abort();
    return controller.signal;
  }
  const abort = () => controller.abort();
  external.addEventListener('abort', abort, { once: true });
  internal.addEventListener('abort', abort, { once: true });
  return controller.signal;
}