import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fetchWithRetry } from '../scripts/lib/fetchWithRetry.js';

/** Real local server: each request is handled by the next handler, the last one repeats. */
async function withServer(handlers, run) {
  let hits = 0;
  const server = createServer((req, res) => {
    const handler = handlers[Math.min(hits, handlers.length - 1)];
    hits += 1;
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`, () => hits);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const drop = (req) => req.socket.destroy();
const hang = () => {};
const reply = (status, headers = {}) => (_req, res) => res.writeHead(status, headers).end('body');
const FAST = { baseDelayMs: 1 };

test('recovers from a dropped connection', () =>
  withServer([drop, reply(200)], async (url, hits) => {
    const res = await fetchWithRetry(url, {}, FAST);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'body');
    assert.equal(hits(), 2);
  }));

test('recovers from an attempt that hangs', () =>
  withServer([hang, reply(200)], async (url) => {
    const res = await fetchWithRetry(url, {}, { ...FAST, timeoutMs: 100 });
    assert.equal(res.status, 200);
  }));

test('returns the last response when a 5xx persists', () =>
  withServer([reply(503)], async (url, hits) => {
    const res = await fetchWithRetry(url, {}, FAST);
    assert.equal(res.status, 503);
    assert.equal(hits(), 3);
  }));

test('does not retry a 4xx', () =>
  withServer([reply(401)], async (url, hits) => {
    assert.equal((await fetchWithRetry(url, {}, FAST)).status, 401);
    assert.equal(hits(), 1);
  }));

test('waits for Retry-After on 429', () =>
  withServer([reply(429, { 'retry-after': '1' }), reply(200)], async (url) => {
    const startedAt = Date.now();
    assert.equal((await fetchWithRetry(url, {}, FAST)).status, 200);
    assert.ok(Date.now() - startedAt >= 950);
  }));

test('gives up on 429 when Retry-After is longer than we are willing to wait', () =>
  withServer([reply(429, { 'retry-after': '3600' })], async (url, hits) => {
    assert.equal((await fetchWithRetry(url, {}, FAST)).status, 429);
    assert.equal(hits(), 1);
  }));

test('the final error names the network cause', () =>
  withServer([drop], async (url, hits) => {
    await assert.rejects(fetchWithRetry(url, {}, FAST), /fetch failed \(UND_ERR_SOCKET/);
    assert.equal(hits(), 3);
  }));

test('the final error does not carry a Telegram token from the URL', async () => {
  const token = `123456789:${'x'.repeat(35)}`;
  await assert.rejects(fetchWithRetry(`http://[bad/bot${token}/getMe`, {}, FAST), (error) => {
    assert.ok(!`${error.stack}${JSON.stringify(error.cause ?? null)}`.includes(token));
    return true;
  });
});
