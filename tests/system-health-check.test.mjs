import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STUB = new URL('./fixtures/health-check/fetch-stub.mjs', import.meta.url).href;
const FAKE_TOKEN = `123456789:${'x'.repeat(35)}`;

const HEALTHY = {
  'supabase.test': [[200, [{ id: 1, title: 't', created_at: '2026-12-24T19:26:41Z' }]]],
  'api.firecrawl.dev': [[200, { success: true }]],
  'api.groq.com': [[200, {}]],
  '/getMe': [[200, { ok: true, result: { username: 'testbot' } }]],
  '/sendMessage': [[200, { ok: true, result: { message_id: 1 } }]],
  'vercel-status.com/api/v2/status.json': [[200, { status: { indicator: 'none', description: 'All Systems Operational' } }]],
};

/** Run the real script with scripted network replies. */
function runHealthCheck(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'health-check-'));
  const log = join(dir, 'fetch.log');
  const githubOutput = join(dir, 'github-output');
  writeFileSync(log, '');
  writeFileSync(githubOutput, '');

  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', STUB, 'scripts/system-health-check.js'],
      {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          FETCH_STUB: JSON.stringify({ ...HEALTHY, ...overrides }),
          FETCH_LOG: log,
          GITHUB_OUTPUT: githubOutput,
          NEXT_PUBLIC_SUPABASE_URL: 'https://supabase.test',
          SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
          FIRECRAWL_API_KEY: 'test-firecrawl-key',
          GROQ_API_KEY: 'test-groq-key',
          TELEGRAM_BOT_TOKEN: FAKE_TOKEN,
          TELEGRAM_CHAT_ID: '1234567890',
        },
      },
      (error, stdout, stderr) => {
        const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        const outputs = readFileSync(githubOutput, 'utf8');
        rmSync(dir, { recursive: true, force: true });
        resolve({
          exitCode: error ? error.code : 0,
          output: stdout + stderr,
          outputs,
          count: (route) => calls.filter((c) => c.route === route).length,
          report: calls
            .filter((c) => c.route === '/sendMessage')
            .map((c) => JSON.parse(c.body).text)
            .join('\n'),
        });
      }
    );
  });
}

// Concurrent: every run is its own process, and most of the time is retry backoff.
describe('system health check', { concurrency: true }, () => {
  // ─── False alarms ───

  test('one dropped Telegram connection does not raise the alarm (2026-12-25 incident)', async () => {
    const run = await runHealthCheck({ '/getMe': ['throw', ...HEALTHY['/getMe']] });
    assert.equal(run.exitCode, 0, run.output);
    assert.equal(run.count('/getMe'), 2);
  });

  test('one dropped connection to Groq or Firecrawl does not raise the alarm', async () => {
    const run = await runHealthCheck({
      'api.groq.com': ['throw', [200, {}]],
      'api.firecrawl.dev': [[503, {}], [200, { success: true }]],
    });
    assert.equal(run.exitCode, 0, run.output);
  });

  test('one dropped connection while sending the report does not raise the alarm', async () => {
    const run = await runHealthCheck({ '/sendMessage': ['throw', ...HEALTHY['/sendMessage']] });
    assert.equal(run.exitCode, 0, run.output);
  });

  test('a rate limit is a warning in the report, not a critical failure', async () => {
    const run = await runHealthCheck({ 'api.groq.com': [[429, {}]], 'api.firecrawl.dev': [[429, {}]] });
    assert.equal(run.exitCode, 0, run.output);
    assert.equal(run.report.match(/HTTP 429/g)?.length, 2, run.report);
  });

  test('no active Vercel incident gives an all-green report', async () => {
    const run = await runHealthCheck();
    assert.equal(run.exitCode, 0, run.output);
    assert.match(run.report, /Tüm sistemler normal çalışıyor/);
  });

  // ─── Real failures still raise it ───

  test('a lasting Telegram outage fails, names the component and logs the network cause', async () => {
    const run = await runHealthCheck({ '/getMe': ['throw'] });
    assert.equal(run.exitCode, 1);
    assert.match(run.output, /ETIMEDOUT/);
    assert.match(run.outputs, /^failed=Telegram Bot$/m);
  });

  test('a rejected key fails at once, without retries', async () => {
    const run = await runHealthCheck({ '/getMe': [[401, {}]] });
    assert.equal(run.exitCode, 1);
    assert.equal(run.count('/getMe'), 1);
  });

  test('Firecrawl running out of credits is a failure', async () => {
    for (const reply of [[402, {}], [429, { error: 'Insufficient credits' }]]) {
      const run = await runHealthCheck({ 'api.firecrawl.dev': [reply] });
      assert.equal(run.exitCode, 1, `HTTP ${reply[0]}: ${run.output}`);
      assert.match(run.outputs, /^failed=Firecrawl$/m);
    }
  });

  test('an active Vercel incident is reported but does not fail the run', async () => {
    const run = await runHealthCheck({
      'vercel-status.com/api/v2/status.json': [[200, { status: { indicator: 'major', description: 'Partial System Outage' } }]],
    });
    assert.equal(run.exitCode, 0, run.output);
    assert.match(run.report, /Partial System Outage/);
  });

  test('the report is in the log even when Telegram never accepts it', async () => {
    const run = await runHealthCheck({ '/sendMessage': ['throw'] });
    assert.equal(run.exitCode, 1);
    assert.match(run.output, /SİSTEM SAĞLIK RAPORU/);
    assert.match(run.outputs, /^failed=Telegram Bot$/m);
  });

  test('the bot token never reaches the log', async () => {
    const run = await runHealthCheck({ '/getMe': ['throw'], '/sendMessage': ['throw'] });
    assert.ok(!run.output.includes(FAKE_TOKEN));
  });
});
