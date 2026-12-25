/**
 * fetch() that survives a network blip.
 *
 * GitHub runners occasionally lose a single connection ("fetch failed"). With one
 * attempt, that turned a healthy scheduled run red and sent a critical alarm.
 *
 * Retried: network errors, timeouts, 5xx and 429. Any other status is returned at
 * once, because a rejected key or a bad request will not fix itself. When the
 * attempts run out, the last Response is returned, or the network error is thrown.
 *
 * A request can be repeated after the server already acted on it, so do not use
 * this where a duplicate would do harm.
 */

import { redactSecrets } from './redact.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * undici reports every network failure as "fetch failed" and keeps the reason in
 * `cause`. The result is a new, redacted error without the original attached:
 * some causes contain the full URL, and Telegram URLs contain the bot token.
 */
function toReadableError(error) {
  const { code, message } = error?.cause ?? {};
  const reason = [code, message].filter(Boolean).join(': ');
  return new Error(redactSecrets(`${error?.message || error}${reason ? ` (${reason})` : ''}`));
}

/**
 * @param {string} url
 * @param {RequestInit} [init] - `signal` is replaced by the per-attempt timeout.
 * @param {{attempts?: number, baseDelayMs?: number, timeoutMs?: number, maxRetryAfterMs?: number}} [options]
 * @returns {Promise<Response>}
 */
export async function fetchWithRetry(
  url,
  init = {},
  { attempts = 3, baseDelayMs = 1000, timeoutMs = 20000, maxRetryAfterMs = 30000 } = {}
) {
  for (let attempt = 1; ; attempt++) {
    const isLast = attempt >= attempts;
    let delayMs = baseDelayMs * 2 ** (attempt - 1);
    let reason;

    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || isLast) return response;

      const retryAfterMs = Number(response.headers.get('retry-after')) * 1000;
      if (retryAfterMs > maxRetryAfterMs) return response;
      if (retryAfterMs > 0) delayMs = retryAfterMs;

      reason = `HTTP ${response.status}`;
      await response.body?.cancel();
    } catch (error) {
      const readable = toReadableError(error);
      if (isLast) throw readable;
      reason = readable.message;
    }

    console.warn(`⚠️  Request attempt ${attempt}/${attempts} failed: ${reason}. Retrying in ${delayMs}ms`);
    await sleep(delayMs);
  }
}
