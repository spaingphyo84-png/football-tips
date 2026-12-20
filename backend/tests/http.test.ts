import { fetchJsonWithRetry, isRetryable } from '../src/utils/http';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

describe('http util', () => {
  it('isRetryable flags 429, 408, 5xx and network errors', () => {
    expect(isRetryable(429)).toBe(true);
    expect(isRetryable(408)).toBe(true);
    expect(isRetryable(500)).toBe(true);
    expect(isRetryable(503)).toBe(true);
    expect(isRetryable(404)).toBe(false);
    expect(isRetryable(200)).toBe(false);
    expect(isRetryable(undefined, 'network')).toBe(true);
  });

  it('returns parsed json on success', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ events: [{ id: 1 }] }),
    } as unknown as Response);
    const result = await fetchJsonWithRetry('https://example.test/api');
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ events: [{ id: 1 }] });
  });

  it('retries a 429 then succeeds and returns the result', async () => {
    const mock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: { get: () => null },
        text: async () => '',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ ok: true }),
      } as unknown as Response);
    global.fetch = mock as unknown as typeof fetch;

    const result = await fetchJsonWithRetry('https://example.test/api', {}, { timeoutMs: 5000 });
    expect(mock).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ ok: true });
  });

  it('returns an error result after exhausting retries without throwing', async () => {
    const mock = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      headers: { get: () => null },
      text: async () => 'bad gateway',
    });
    global.fetch = mock as unknown as typeof fetch;

    const result = await fetchJsonWithRetry('https://example.test/api', {}, { timeoutMs: 5000, maxRetries: 1 });
    expect(mock).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('HTTP 502');
  });
});