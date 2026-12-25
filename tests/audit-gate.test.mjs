import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAudit } from '../scripts/ci/audit-gate.mjs';

const ID = 'GHSA-aaaa-bbbb-cccc';
const EXCEPTIONS = [{ id: ID, package: 'domutils', expires: '2027-01-24', reason: 'no fix' }];
const TODAY = new Date('2026-12-25T12:00:00Z');

const advisory = (id, name, severity) => ({
  name,
  severity,
  title: `${name} problem`,
  url: `https://github.com/advisories/${id}`,
});

/** npm audit --json report: `cheerio` is only affected through the listed advisories. */
const report = (...advisories) => ({
  auditReportVersion: 2,
  vulnerabilities: Object.fromEntries([
    ...advisories.map((a) => [a.name, { name: a.name, severity: a.severity, via: [a] }]),
    ['cheerio', { name: 'cheerio', severity: 'high', via: advisories.map((a) => a.name) }],
  ]),
});

const blockedIds = (...args) => evaluateAudit(...args).blocking.map((a) => a.id);

test('an excepted advisory does not block', () => {
  const result = evaluateAudit(report(advisory(ID, 'domutils', 'high')), EXCEPTIONS, TODAY);
  assert.deepEqual(result.blocking, []);
  assert.deepEqual(result.excepted.map((a) => a.id), [ID]);
});

test('another high or critical advisory still blocks, also in the same package', () => {
  for (const severity of ['high', 'critical']) {
    const other = advisory('GHSA-dddd-eeee-ffff', 'domutils', severity);
    const both = report(other);
    both.vulnerabilities.domutils.via.push(advisory(ID, 'domutils', 'high'));
    assert.deepEqual(blockedIds(both, EXCEPTIONS, TODAY), ['GHSA-dddd-eeee-ffff']);
  }
});

test('the exception applies only to its own package', () => {
  assert.deepEqual(blockedIds(report(advisory(ID, 'parse5', 'high')), EXCEPTIONS, TODAY), [ID]);
});

test('the exception holds through its last day, then blocks again', () => {
  const audit = report(advisory(ID, 'domutils', 'high'));
  assert.deepEqual(blockedIds(audit, EXCEPTIONS, new Date('2027-01-24T23:59:00Z')), []);
  assert.deepEqual(blockedIds(audit, EXCEPTIONS, new Date('2027-01-25T00:00:00Z')), [ID]);
});

test('an exception without a valid expiry date is rejected', () => {
  const audit = report(advisory(ID, 'domutils', 'high'));
  for (const expires of [undefined, 'never', '']) {
    assert.throws(() => evaluateAudit(audit, [{ ...EXCEPTIONS[0], expires }], TODAY), /expires/);
  }
});

test('low and moderate advisories do not block, as with --audit-level=high', () => {
  assert.deepEqual(blockedIds(report(advisory(ID, 'x', 'moderate'), advisory(ID, 'y', 'low')), [], TODAY), []);
});

test('a report without audit data is an error, not a pass', () => {
  assert.throws(() => evaluateAudit({ error: { code: 'ENOAUDIT', summary: 'registry down' } }, [], TODAY), /registry down/);
  assert.throws(() => evaluateAudit({}, [], TODAY));
});
