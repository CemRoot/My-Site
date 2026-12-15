#!/usr/bin/env node
/**
 * Source canary: cheap live contract check for the NuvemMag source.
 * No Firecrawl, no Groq, no database — plain fetch + the same pure parsers the
 * scraper uses (scripts/lib/scraper/source/nuvemmagSite.js).
 *
 * Contract (violations → exit code 1):
 *   • RSS feed has ≥ MIN_RSS_DATED_ITEMS items with a valid publish date
 *   • every configured category listing yields ≥ MIN_CATEGORY_CANDIDATES candidate(s)
 *   • each sampled article (newest from RSS) extracts with content ≥ MIN_ARTICLE_CONTENT_CHARS,
 *     a valid publish date, and a known content selector (not the generic fallback)
 *
 * Usage:  node scripts/ci/source-canary.mjs [--articles=N]
 * Env (optional): TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID → alert on violation
 *                 (sent through scripts/ci/github-send-telegram.cjs).
 */

import { execFileSync } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { SCRAPER_CONFIG } from '../lib/scraper/config.js';
import { isFallbackSelector } from '../lib/scraper/sourceHealth.js';
import {
  RSS_URL,
  categoryListingUrl,
  extractArticleFromHtml,
  extractListingCandidates,
  parseRssFeed,
} from '../lib/scraper/source/nuvemmagSite.js';
import telegramHtml from './telegram-html-escape.cjs';

const { escapeTelegramHtml } = telegramHtml;

export const MIN_RSS_DATED_ITEMS = 10;
export const MIN_CATEGORY_CANDIDATES = 1;
export const MIN_ARTICLE_CONTENT_CHARS = 300;
export const DEFAULT_SAMPLE_ARTICLES = 5;

const FETCH_TIMEOUT_MS = 20000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SEND_TELEGRAM_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'github-send-telegram.cjs');

// ─── Pure contract checks (unit-testable with fixtures) ───

function isValidDate(value) {
  return Boolean(value) && !Number.isNaN(Date.parse(value));
}

function result(check, target, ok, detail) {
  return { check, target, ok, detail };
}

export function checkRss(items) {
  const list = Array.isArray(items) ? items : [];
  const dated = list.filter(item => isValidDate(item?.publishedAt)).length;
  return result(
    'rss',
    RSS_URL,
    dated >= MIN_RSS_DATED_ITEMS,
    `${dated}/${list.length} dated items (need ≥ ${MIN_RSS_DATED_ITEMS})`
  );
}

export function checkCategory(slug, candidates) {
  const count = Array.isArray(candidates) ? candidates.length : 0;
  return result(
    'category',
    slug,
    count >= MIN_CATEGORY_CANDIDATES,
    `${count} candidate(s) (need ≥ ${MIN_CATEGORY_CANDIDATES})`
  );
}

export function checkArticle(url, article) {
  if (!article) {
    return result('article', url, false, 'extraction returned null (no content selector matched)');
  }
  const problems = [];
  const contentChars = String(article.contentMarkdown || '').trim().length;
  if (contentChars < MIN_ARTICLE_CONTENT_CHARS) {
    problems.push(`content ${contentChars} chars < ${MIN_ARTICLE_CONTENT_CHARS}`);
  }
  if (!isValidDate(article.rawDate)) {
    problems.push(`invalid date "${article.rawDate ?? ''}"`);
  }
  if (!article.selectorUsed || isFallbackSelector(article.selectorUsed)) {
    problems.push(`selector "${article.selectorUsed ?? 'none'}" is not a known content selector`);
  }
  const summary = `${contentChars} chars, selector=${article.selectorUsed ?? 'none'}`;
  return result('article', url, problems.length === 0, problems.length ? problems.join('; ') : summary);
}

export function fetchFailure(check, target, error) {
  // undici wraps the real network error (ENOTFOUND, ECONNRESET, timeout…) in `cause`.
  const cause = error.cause?.code || error.cause?.message;
  return result(check, target, false, `fetch failed: ${error.message}${cause ? ` (${cause})` : ''}`);
}

export function formatResultsTable(results) {
  const rows = results.map(r => [r.ok ? 'PASS' : 'FAIL', r.check, r.target, r.detail]);
  const headers = ['STATUS', 'CHECK', 'TARGET', 'DETAIL'];
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map(row => String(row[i]).length))
  );
  const format = row => row.map((cell, i) => String(cell).padEnd(widths[i])).join('  ').trimEnd();
  return [format(headers), widths.map(w => '-'.repeat(w)).join('  '), ...rows.map(format)].join('\n');
}

export function buildCanaryTelegramMessage(results, runUrl = '') {
  const failures = results.filter(r => !r.ok);
  const lines = [
    '🚨 <b>Kaynak site yapısı değişmiş olabilir</b>',
    `Source canary: <b>${failures.length}/${results.length}</b> contract check(s) failed.`,
    '',
    ...failures.slice(0, 10).map(r =>
      `• <code>${escapeTelegramHtml(r.check)}</code> ${escapeTelegramHtml(r.target)}\n  ${escapeTelegramHtml(r.detail)}`
    ),
  ];
  if (failures.length > 10) lines.push(`• …and ${failures.length - 10} more`);
  lines.push(
    '',
    '🔧 Seçicileri kontrol et: <code>scripts/lib/scraper/source/nuvemmagSite.js</code>',
    '🧪 Doğrula: <code>node scripts/ci/source-canary.mjs</code>'
  );
  if (runUrl) lines.push(`🔗 <a href="${escapeTelegramHtml(runUrl)}">Workflow run</a>`);
  return lines.join('\n');
}

export function parseSampleSize(argv = process.argv) {
  const flag = argv.find(arg => arg.startsWith('--articles='));
  const value = flag ? Number.parseInt(flag.split('=')[1], 10) : DEFAULT_SAMPLE_ARTICLES;
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_SAMPLE_ARTICLES;
}

// ─── Live run ───

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function runRssCheck() {
  try {
    const items = parseRssFeed(await fetchText(RSS_URL));
    return { items, check: checkRss(items) };
  } catch (error) {
    return { items: [], check: fetchFailure('rss', RSS_URL, error) };
  }
}

async function runCategoryCheck(category) {
  const url = categoryListingUrl(category.slug);
  try {
    return checkCategory(category.slug, extractListingCandidates(await fetchText(url)));
  } catch (error) {
    return fetchFailure('category', category.slug, error);
  }
}

async function runArticleCheck(url) {
  try {
    return checkArticle(url, extractArticleFromHtml(await fetchText(url), url));
  } catch (error) {
    return fetchFailure('article', url, error);
  }
}

function newestUrls(rssItems, count) {
  return [...rssItems]
    .filter(item => item?.url)
    .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
    .slice(0, count)
    .map(item => item.url);
}

function sendTelegramAlert(message) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) {
    console.log('ℹ️  Telegram credentials not set — skipping alert.');
    return;
  }
  try {
    execFileSync(process.execPath, [SEND_TELEGRAM_SCRIPT], {
      env: { ...process.env, TELEGRAM_MESSAGE_BODY: message },
      stdio: 'inherit',
    });
  } catch {
    // The helper already logged a redacted error; the canary verdict is the exit code.
    console.error('⚠️  Telegram alert could not be sent.');
  }
}

function getRunUrl() {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  return GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
    ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
    : '';
}

async function main() {
  const sampleSize = parseSampleSize();
  console.log(`🐤 Source canary — RSS, ${SCRAPER_CONFIG.CATEGORIES.length} categories, ${sampleSize} article(s)\n`);

  const rss = await runRssCheck();
  const results = [rss.check];
  for (const category of SCRAPER_CONFIG.CATEGORIES) {
    results.push(await runCategoryCheck(category));
  }
  for (const url of newestUrls(rss.items, sampleSize)) {
    results.push(await runArticleCheck(url));
  }

  console.log(formatResultsTable(results));
  const failures = results.filter(r => !r.ok);
  console.log(`\n${failures.length ? '❌' : '✅'} ${results.length - failures.length}/${results.length} checks passed`);

  if (failures.length) {
    sendTelegramAlert(buildCanaryTelegramMessage(results, getRunUrl()));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('❌ Source canary crashed:', error);
    process.exitCode = 1;
  });
}
