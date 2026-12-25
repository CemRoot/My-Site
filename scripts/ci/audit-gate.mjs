#!/usr/bin/env node
/**
 * Fail on high/critical vulnerabilities, like `npm audit --audit-level=high`, except
 * for the advisories listed in audit-exceptions.json.
 *
 * npm audit cannot ignore a single advisory, so one without a fix would block every
 * PR. An exception names one advisory in one package and stops working after its
 * `expires` date. If npm audit gives no usable report, the gate fails.
 *
 * Usage: node scripts/ci/audit-gate.mjs
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BLOCKING_SEVERITIES = ['high', 'critical'];

function isActive(exception, now) {
  const lastDay = /^\d{4}-\d{2}-\d{2}$/.test(exception.expires ?? '')
    ? Date.parse(`${exception.expires}T23:59:59.999Z`)
    : NaN;
  if (Number.isNaN(lastDay)) {
    throw new Error(`Exception ${exception.id} needs an "expires" date (YYYY-MM-DD)`);
  }
  return now.getTime() <= lastDay;
}

/**
 * @param {object} report - `npm audit --json` output.
 * @param {Array<{id: string, package: string, expires: string, reason: string}>} exceptions
 * @param {Date} now
 */
export function evaluateAudit(report, exceptions, now) {
  if (!report?.vulnerabilities) {
    throw new Error(`npm audit gave no report: ${report?.error?.summary || report?.message || 'unknown error'}`);
  }

  const active = exceptions.filter((exception) => isActive(exception, now));

  // `via` holds an advisory object where the problem is, and only a package name
  // where it is inherited from a dependency that is listed itself.
  const advisories = new Map();
  for (const { via } of Object.values(report.vulnerabilities)) {
    for (const advisory of via) {
      if (typeof advisory === 'string' || !BLOCKING_SEVERITIES.includes(advisory.severity)) continue;
      const id = advisory.url.split('/').pop();
      advisories.set(`${advisory.name} ${id}`, { ...advisory, id });
    }
  }

  const blocking = [];
  const excepted = [];
  for (const advisory of advisories.values()) {
    const exception = active.find((e) => e.id === advisory.id && e.package === advisory.name);
    if (exception) excepted.push({ ...advisory, expires: exception.expires });
    else blocking.push(advisory);
  }
  return { blocking, excepted };
}

function main() {
  const exceptions = JSON.parse(readFileSync(new URL('./audit-exceptions.json', import.meta.url), 'utf8'));
  // npm exits non-zero when it finds anything, so judge the report, not the exit code.
  const { stdout, error } = spawnSync('npm', ['audit', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (error) throw error;

  const { blocking, excepted } = evaluateAudit(JSON.parse(stdout), exceptions, new Date());

  for (const a of excepted) {
    console.log(`⚠️  Allowed until ${a.expires}: ${a.name} (${a.severity}) ${a.title} ${a.url}`);
  }
  for (const a of blocking) {
    console.error(`❌ ${a.name} (${a.severity}) ${a.title} ${a.url}`);
  }
  if (blocking.length > 0) {
    console.error(`\n${blocking.length} high/critical advisories. Run \`npm audit\` for the full report.`);
    process.exitCode = 1;
    return;
  }
  console.log('✅ No other high or critical vulnerabilities.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error('❌ audit-gate:', error.message);
    process.exitCode = 1;
  }
}
