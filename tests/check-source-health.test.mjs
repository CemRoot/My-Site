import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateSourceHealth } from '../scripts/ci/check-source-health.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/ci/check-source-health.mjs', import.meta.url));
const LAYOUT_CHANGED_REPORT = {
  sourceHealth: {
    status: 'layout_changed',
    reasons: [{ code: 'DETAIL_EXTRACTION_FAILING', message: '11/11 detail extractions failed (100%)' }],
  },
};

function runGate(report) {
  const dir = mkdtempSync(join(tmpdir(), 'source-health-'));
  const reportPath = join(dir, 'report.json');
  writeFileSync(reportPath, JSON.stringify(report));
  try {
    return { code: 0, output: execFileSync(process.execPath, [SCRIPT], { env: { ...process.env, REPORT_PATH: reportPath } }).toString() };
  } catch (error) {
    return { code: error.status, output: error.stdout.toString() };
  }
}

test('layout_changed fails with the reasons and a fix hint', () => {
  const result = evaluateSourceHealth(LAYOUT_CHANGED_REPORT);
  assert.equal(result.fail, true);
  assert.match(result.message, /11\/11 detail extractions failed/);
  assert.match(result.message, /nuvemmagSite\.js/);
});

test('degraded and ok runs pass', () => {
  assert.equal(evaluateSourceHealth({ sourceHealth: { status: 'degraded', reasons: [{ message: 'x' }] } }).fail, false);
  assert.equal(evaluateSourceHealth({ sourceHealth: { status: 'ok', reasons: [] } }).fail, false);
});

test('reports without source health pass', () => {
  assert.equal(evaluateSourceHealth({}).fail, false);
  assert.equal(evaluateSourceHealth(null).fail, false);
});

test('CLI exits 1 with a GitHub error annotation on layout_changed', () => {
  const { code, output } = runGate(LAYOUT_CHANGED_REPORT);
  assert.equal(code, 1);
  assert.match(output, /^::error title=Source layout changed::/m);
});

test('CLI exits 0 on a healthy run', () => {
  const { code, output } = runGate({ sourceHealth: { status: 'ok', reasons: [] } });
  assert.equal(code, 0);
  assert.match(output, /Source health: ok/);
});
