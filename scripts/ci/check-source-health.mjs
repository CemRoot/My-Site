/**
 * CI gate: fails the scrape job when the run report says the source layout changed.
 *
 * Runs after the Telegram summary has been sent, so the alert is never lost; the red
 * job makes the outage visible on GitHub Actions too instead of a green 0-save run.
 *
 * Env: REPORT_PATH — path to the tech-news run report JSON. A missing report or an
 * older report without `sourceHealth` passes (nothing to judge).
 */

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SOURCE_HEALTH_STATUS } from '../lib/scraper/sourceHealth.js';

/**
 * @param {object|null} report - Parsed run report.
 * @returns {{ fail: boolean, message: string }}
 */
export function evaluateSourceHealth(report) {
  const health = report?.sourceHealth;
  if (!health) return { fail: false, message: 'No source health in run report; skipping gate.' };

  const reasons = (health.reasons || []).map(reason => reason.message).join('; ');
  if (health.status === SOURCE_HEALTH_STATUS.LAYOUT_CHANGED) {
    return {
      fail: true,
      message: `Source layout changed: ${reasons || 'no reason given'}. ` +
        'Check scripts/lib/scraper/source/nuvemmagSite.js and run node scripts/ci/source-canary.mjs.',
    };
  }
  const suffix = reasons ? ` (${reasons})` : '';
  return { fail: false, message: `Source health: ${health.status}${suffix}` };
}

function main() {
  const reportPath = process.env.REPORT_PATH;
  if (!reportPath) {
    console.log('No run report found; skipping source health gate.');
    return;
  }
  const { fail, message } = evaluateSourceHealth(JSON.parse(readFileSync(reportPath, 'utf8')));
  if (fail) {
    console.log(`::error title=Source layout changed::${message}`);
    process.exitCode = 1;
    return;
  }
  console.log(message);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
