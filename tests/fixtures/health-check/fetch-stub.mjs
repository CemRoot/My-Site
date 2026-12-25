/**
 * Preloaded (node --import) into a real script run: replaces global fetch with
 * scripted replies so the script is exercised end to end without a network.
 *
 * FETCH_STUB  JSON: { "<url substring>": [reply, …] }. A reply is "throw" or
 *             [status, body]; a string body is sent as is, anything else as JSON.
 *             Replies are used in order; the last one repeats.
 * FETCH_LOG   file that receives one JSON line per call.
 */
import { appendFileSync } from 'node:fs';

const routes = Object.entries(JSON.parse(process.env.FETCH_STUB));
const used = {};

globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url ?? input);
  const [route, replies] = routes.find(([part]) => url.includes(part)) ?? [];
  if (!route) throw new Error(`fetch-stub: no route for ${url}`);

  appendFileSync(process.env.FETCH_LOG, `${JSON.stringify({ route, body: String(init.body ?? '') })}\n`);
  used[route] = (used[route] ?? 0) + 1;
  const reply = replies[Math.min(used[route], replies.length) - 1];

  if (reply === 'throw') {
    const cause = Object.assign(new Error('connect ETIMEDOUT 192.0.2.1:443'), { code: 'ETIMEDOUT' });
    throw new TypeError('fetch failed', { cause });
  }
  const [status, body] = reply;
  return new Response(body === undefined || typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'content-range': '0-0/318' },
  });
};
