import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  checkArticle,
  checkCategory,
  checkRss,
  buildCanaryTelegramMessage,
  formatResultsTable,
  parseSampleSize,
  DEFAULT_SAMPLE_ARTICLES,
  MIN_ARTICLE_CONTENT_CHARS,
} from '../scripts/ci/source-canary.mjs';
import {
  extractArticleFromHtml,
  extractListingCandidates,
  parseRssFeed,
} from '../scripts/lib/scraper/source/nuvemmagSite.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/nuvemmag/', import.meta.url));
const fixture = (relativePath) => readFileSync(`${FIXTURES}${relativePath}`, 'utf8');
const articleFixtures = readdirSync(`${FIXTURES}article`).filter((name) => !name.startsWith('_'));
const articleUrl = (fileName) => `https://nuvemmag.com/${fileName.replace(/\.html$/, '')}`;

// ─── Contract holds on the 2026-12-15 live snapshot ───

test('canary contract: RSS fixture passes', () => {
  const check = checkRss(parseRssFeed(fixture('rss.xml')));
  assert.equal(check.ok, true, check.detail);
});

test('canary contract: every category fixture passes', () => {
  for (const fileName of readdirSync(`${FIXTURES}category`)) {
    const check = checkCategory(fileName, extractListingCandidates(fixture(`category/${fileName}`)));
    assert.equal(check.ok, true, `${fileName}: ${check.detail}`);
  }
});

test('canary contract: every article fixture passes', () => {
  for (const fileName of articleFixtures) {
    const html = fixture(`article/${fileName}`);
    const check = checkArticle(articleUrl(fileName), extractArticleFromHtml(html, articleUrl(fileName)));
    assert.equal(check.ok, true, `${fileName}: ${check.detail}`);
  }
});

// ─── Contract catches the failure modes we care about ───

test('canary contract: content selector renamed (markup change) → article check fails', () => {
  const fileName = articleFixtures[0];
  const html = fixture(`article/${fileName}`).replaceAll('rich-prose', 'renamed-body');
  const check = checkArticle(articleUrl(fileName), extractArticleFromHtml(html, articleUrl(fileName)));
  assert.equal(check.ok, false);
});

test('canary contract: 404 page → article check fails', () => {
  const url = 'https://nuvemmag.com/sayfa';
  assert.equal(checkArticle(url, extractArticleFromHtml(fixture('article/_404.html'), url)).ok, false);
});

test('checkArticle reports each violated rule', () => {
  const check = checkArticle('https://nuvemmag.com/x', {
    contentMarkdown: 'short',
    rawDate: 'not a date',
    selectorUsed: 'fallback:generic',
  });
  assert.equal(check.ok, false);
  assert.match(check.detail, new RegExp(`content 5 chars < ${MIN_ARTICLE_CONTENT_CHARS}`));
  assert.match(check.detail, /invalid date/);
  assert.match(check.detail, /fallback:generic/);
  assert.match(checkArticle('https://nuvemmag.com/x', null).detail, /returned null/);
});

test('checkRss / checkCategory fail below thresholds', () => {
  assert.equal(checkRss([{ publishedAt: '2026-12-15T00:00:00Z' }]).ok, false);
  assert.equal(checkRss(undefined).ok, false);
  assert.equal(checkCategory('gundem', []).ok, false);
});

// ─── Output helpers ───

test('parseSampleSize reads --articles=N and falls back to the default', () => {
  assert.equal(parseSampleSize(['node', 'canary', '--articles=3']), 3);
  assert.equal(parseSampleSize(['node', 'canary', '--articles=0']), 0);
  assert.equal(parseSampleSize(['node', 'canary', '--articles=abc']), DEFAULT_SAMPLE_ARTICLES);
  assert.equal(parseSampleSize(['node', 'canary']), DEFAULT_SAMPLE_ARTICLES);
});

test('formatResultsTable and Telegram alert list failures (escaped)', () => {
  const results = [
    { check: 'rss', target: 'https://nuvemmag.com/rss.xml', ok: true, detail: '49/49 dated items' },
    { check: 'category', target: 'gundem', ok: false, detail: '0 candidate(s) <none>' },
  ];
  const table = formatResultsTable(results);
  assert.match(table, /^STATUS\s+CHECK\s+TARGET\s+DETAIL/);
  assert.match(table, /FAIL\s+category\s+gundem/);

  const message = buildCanaryTelegramMessage(results, 'https://github.com/o/r/actions/runs/1');
  assert.ok(message.startsWith('🚨 <b>Kaynak site yapısı değişmiş olabilir</b>'));
  assert.match(message, /1\/2<\/b> contract check\(s\) failed/);
  assert.match(message, /0 candidate\(s\) &lt;none&gt;/);
  assert.doesNotMatch(message, /rss\.xml/);
  assert.match(message, /actions\/runs\/1/);
});
