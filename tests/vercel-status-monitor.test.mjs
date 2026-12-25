import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STUB = new URL('./fixtures/health-check/fetch-stub.mjs', import.meta.url).href;

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;');

/** One update, in the markup vercel-status.com served on 2026-12-25. */
const update = (status, text) =>
  `<p> <small>Dec <var data-var='date'>21</var>, <var data-var='time'>13:52</var> UTC</small><br> <strong>${status}</strong> - ${text} </p>`;

/** pubDate is the time of the latest update, as in the real feed. */
const feed = ({ hoursAgo, updates, title = 'Blob API errors' }) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Vercel Status - Incident History</title><item>
<title>${escapeXml(title)}</title>
<description>
${escapeXml(updates.join(' '))}      </description>
<pubDate>${new Date(Date.now() - hoursAgo * 3600_000).toUTCString()}</pubDate>
<link>https://www.vercel-status.com/incidents/abc123</link>
</item></channel></rss>`;

/** Run the real monitor against one feed; returns the Telegram messages it sent. */
function runMonitor(incident, notifiedLookup = [404, { code: 'PGRST205', message: 'Could not find the table' }]) {
  const dir = mkdtempSync(join(tmpdir(), 'vercel-monitor-'));
  const log = join(dir, 'fetch.log');
  writeFileSync(log, '');
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--import', STUB, 'scripts/vercel-status-monitor.js'],
      {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          FETCH_STUB: JSON.stringify({
            'history.rss': [[200, feed(incident)]],
            '/sendMessage': [[200, { ok: true, result: {} }]],
            'supabase.test': [notifiedLookup],
          }),
          FETCH_LOG: log,
          NEXT_PUBLIC_SUPABASE_URL: 'https://supabase.test',
          SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
          TELEGRAM_BOT_TOKEN: 'test-token',
          TELEGRAM_CHAT_ID: '1',
        },
      },
      (error, stdout, stderr) => {
        const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        rmSync(dir, { recursive: true, force: true });
        if (error) return reject(new Error(stdout + stderr));
        resolve(calls.filter((c) => c.route === '/sendMessage').map((c) => JSON.parse(c.body).text));
      }
    );
  });
}

describe('vercel status monitor', { concurrency: true }, () => {
  test('reports an active incident that was updated since the previous run, with its real status', async () => {
    const messages = await runMonitor({
      hoursAgo: 5,
      updates: [update('Monitoring', 'Error rates have recovered.'), update('Investigating', 'Looking.')],
    });
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Status: <b>Monitoring<\/b>/);
    assert.match(messages[0], /Error rates have recovered\./);
    assert.match(messages[0], /Dec 21, 13:52 UTC - <b>Investigating<\/b>/);
  });

  test('stays silent about an incident that was over hours ago', async () => {
    assert.deepEqual(await runMonitor({ hoursAgo: 5, updates: [update('Resolved', 'Done.')] }), []);
  });

  test('still reports an incident that was resolved minutes ago', async () => {
    const messages = await runMonitor({ hoursAgo: 0.1, updates: [update('Resolved', 'Fixed.')] });
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Status: <b>Resolved<\/b>/);
  });

  test('does not report an incident twice', async () => {
    const incident = { hoursAgo: 1, updates: [update('Monitoring', 'Still watching.')] };
    assert.deepEqual(await runMonitor(incident, [200, { id: 1 }]), []);
  });

  test('ignores an incident outside the window', async () => {
    assert.deepEqual(await runMonitor({ hoursAgo: 7, updates: [update('Monitoring', 'Old.')] }), []);
  });

  test('escapes incident text, so Telegram accepts the message', async () => {
    const [message] = await runMonitor({
      hoursAgo: 1,
      title: 'Latency < 5s & errors',
      updates: [update('Identified', 'Builds with <a href="https://x.test">p99 &lt; 5s</a> &amp; retries&nbsp;fail')],
    });
    assert.match(message, /<b>Latency &lt; 5s &amp; errors<\/b>/);
    assert.match(message, /<i>Builds with p99 &lt; 5s &amp; retries fail<\/i>/);
  });
});
