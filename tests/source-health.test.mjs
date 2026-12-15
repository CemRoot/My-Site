import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  assessSourceHealth,
  isFallbackSelector,
  SOURCE_HEALTH_STATUS,
  MIN_DETAIL_ATTEMPTS_FOR_LAYOUT_CHANGE,
  LAYOUT_CHANGED_FAILURE_RATIO,
  DEGRADED_FAILURE_RATIO,
  DEGRADED_UNDATED_RATIO,
} from '../scripts/lib/scraper/sourceHealth.js';

const require = createRequire(import.meta.url);
const { buildSuccessMessage, buildSourceHealthBlock } = require('../scripts/ci/telegram-tech-news-success-message.cjs');

const { OK, DEGRADED, LAYOUT_CHANGED } = SOURCE_HEALTH_STATUS;
const codes = (health) => health.reasons.map((reason) => reason.code);

/** A typical healthy scrape: 120 raw links, mostly dated, all details extracted with the primary selector. */
const HEALTHY_RUN = {
  detailAttempts: 8,
  detailFailures: 0,
  fallbackSelectorUses: 0,
  discoveredCandidates: 120,
  emptyCategories: [],
  candidates: 60,
  undatedCandidates: 5,
};

// ─── assessSourceHealth: overall verdicts ───

test('healthy run is ok with no reasons', () => {
  const health = assessSourceHealth(HEALTHY_RUN);
  assert.equal(health.status, OK);
  assert.deepEqual(health.reasons, []);
});

test('2026-12-15 incident numbers (11/11 detail failures, nothing dated) → layout_changed', () => {
  const health = assessSourceHealth({
    detailAttempts: 11,
    detailFailures: 11,
    fallbackSelectorUses: 0,
    discoveredCandidates: 11,
    emptyCategories: [],
    candidates: 11,
    undatedCandidates: 11,
  });
  assert.equal(health.status, LAYOUT_CHANGED);
  assert.deepEqual(codes(health), ['DETAIL_EXTRACTION_FAILING', 'CANDIDATES_UNDATED']);
  assert.match(health.reasons[0].message, /11\/11 detail extractions found no content \(100%\)/);
});

test('empty input is ok (nothing to judge)', () => {
  const health = assessSourceHealth();
  assert.equal(health.status, OK);
  assert.equal(health.stats.discoveredCandidates, null);
});

test('layout reasons are listed before degraded reasons', () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, detailAttempts: 5, detailFailures: 5, fallbackSelectorUses: 1 });
  assert.deepEqual(codes(health), ['DETAIL_EXTRACTION_FAILING', 'FALLBACK_SELECTOR_USED']);
});

// ─── discovery ───

test('zero discovered candidates across all categories → layout_changed', () => {
  const health = assessSourceHealth({ discoveredCandidates: 0, emptyCategories: ['AI', 'Tech'] });
  assert.equal(health.status, LAYOUT_CHANGED);
  assert.deepEqual(codes(health), ['NO_CANDIDATES_DISCOVERED']);
});

test('discovery not run (null, replay/force modes) is never judged on discovery', () => {
  assert.equal(assessSourceHealth({ discoveredCandidates: null }).status, OK);
  assert.equal(assessSourceHealth({ discoveredCandidates: undefined, emptyCategories: ['AI'] }).status, OK);
});

test('some empty categories → degraded and names them', () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, emptyCategories: ['Science', 'News'] });
  assert.equal(health.status, DEGRADED);
  assert.deepEqual(codes(health), ['EMPTY_CATEGORIES']);
  assert.match(health.reasons[0].message, /2 categories: Science, News/);
});

test('single empty category uses singular wording', () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, emptyCategories: ['Science'] });
  assert.match(health.reasons[0].message, /1 category: Science/);
});

// ─── detail failure ratio boundaries ───

test(`failure ratio exactly ${LAYOUT_CHANGED_FAILURE_RATIO} with enough attempts → layout_changed`, () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, detailAttempts: 10, detailFailures: 8 });
  assert.equal(health.status, LAYOUT_CHANGED);
});

test('failure ratio just below layout threshold → degraded', () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, detailAttempts: 10, detailFailures: 7 });
  assert.equal(health.status, DEGRADED);
  assert.deepEqual(codes(health), ['DETAIL_EXTRACTION_FAILURES']);
});

test(`all failures but fewer than ${MIN_DETAIL_ATTEMPTS_FOR_LAYOUT_CHANGE} attempts → only degraded`, () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, detailAttempts: 2, detailFailures: 2 });
  assert.equal(health.status, DEGRADED);
});

test(`exactly ${MIN_DETAIL_ATTEMPTS_FOR_LAYOUT_CHANGE} attempts all failing → layout_changed`, () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, detailAttempts: 3, detailFailures: 3 });
  assert.equal(health.status, LAYOUT_CHANGED);
});

test(`failure ratio exactly ${DEGRADED_FAILURE_RATIO} → degraded`, () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, detailAttempts: 10, detailFailures: 3 });
  assert.equal(health.status, DEGRADED);
});

test('failure ratio just below degraded threshold → ok', () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, detailAttempts: 10, detailFailures: 2 });
  assert.equal(health.status, OK);
});

test('failures are clamped to attempts and garbage counts are treated as 0', () => {
  const health = assessSourceHealth({ detailAttempts: 4, detailFailures: 99, candidates: 'x', undatedCandidates: -3 });
  assert.equal(health.stats.detailFailures, 4);
  assert.equal(health.stats.failureRatio, 1);
  assert.equal(health.stats.candidates, 0);
  assert.equal(health.status, LAYOUT_CHANGED);
});

// ─── fallback selector ───

test('any generic-fallback selector use → degraded', () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, fallbackSelectorUses: 1 });
  assert.equal(health.status, DEGRADED);
  assert.deepEqual(codes(health), ['FALLBACK_SELECTOR_USED']);
});

test('isFallbackSelector recognises fallback selectors only', () => {
  assert.equal(isFallbackSelector('fallback:generic'), true);
  assert.equal(isFallbackSelector('.rich-prose'), false);
  assert.equal(isFallbackSelector(undefined), false);
  assert.equal(isFallbackSelector(null), false);
});

// ─── undated candidates ───

test(`undated ratio exactly ${DEGRADED_UNDATED_RATIO} → degraded`, () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, candidates: 10, undatedCandidates: 9 });
  assert.equal(health.status, DEGRADED);
  assert.deepEqual(codes(health), ['CANDIDATES_UNDATED']);
});

test('undated ratio just below threshold → ok', () => {
  const health = assessSourceHealth({ ...HEALTHY_RUN, candidates: 100, undatedCandidates: 89 });
  assert.equal(health.status, OK);
});

test('zero candidates does not trigger the undated rule', () => {
  const health = assessSourceHealth({ candidates: 0, undatedCandidates: 0 });
  assert.equal(health.status, OK);
});

// ─── Telegram success message ───

const BASE_REPORT = {
  scraper: 'firecrawl',
  metrics: { saved: 0, scrapeFailed: 11, failed: 11, newAfterDbCheck: 11 },
  batches: { failed: [] },
};

test('telegram: layout_changed puts the alert block first with reasons and hints', () => {
  const sourceHealth = assessSourceHealth({ detailAttempts: 11, detailFailures: 11, candidates: 11, undatedCandidates: 11 });
  const message = buildSuccessMessage({ ...BASE_REPORT, sourceHealth });
  assert.ok(message.startsWith('🚨 <b>Kaynak site yapısı değişmiş olabilir</b>'));
  assert.match(message, /11\/11 detail extractions found no content/);
  assert.match(message, /scripts\/lib\/scraper\/source\/nuvemmagSite\.js/);
  assert.match(message, /node scripts\/ci\/source-canary\.mjs/);
});

test('telegram: degraded shows a warning line, not the layout alert', () => {
  const sourceHealth = assessSourceHealth({ ...HEALTHY_RUN, fallbackSelectorUses: 2 });
  const message = buildSuccessMessage({ ...BASE_REPORT, sourceHealth });
  assert.ok(message.startsWith('⚠️ <b>Kaynak sağlığı: kısmi bozulma</b>'));
  assert.doesNotMatch(message, /Kaynak site yapısı/);
  assert.match(message, /2 article\(s\) extracted only via the generic fallback selector/);
});

test('telegram: ok and missing sourceHealth (old artifacts) add nothing', () => {
  const withOk = buildSuccessMessage({ ...BASE_REPORT, sourceHealth: assessSourceHealth(HEALTHY_RUN) });
  const without = buildSuccessMessage(BASE_REPORT);
  assert.equal(withOk, without);
  assert.ok(without.startsWith('❌ <b>News Scraper'));
  assert.deepEqual(buildSourceHealthBlock(undefined), []);
});

test('telegram: health reasons are HTML-escaped', () => {
  const block = buildSourceHealthBlock({
    status: 'degraded',
    reasons: [{ code: 'EMPTY_CATEGORIES', message: 'No candidates in 1 category: <AI & ML>' }],
  });
  assert.ok(block.includes('• No candidates in 1 category: &lt;AI &amp; ML&gt;'));
});
