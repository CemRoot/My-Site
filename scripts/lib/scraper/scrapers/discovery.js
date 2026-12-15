/**
 * Category discovery shared by every scraper: turns NuvemMag listing pages and
 * the RSS feed into ranked discovery candidates for the orchestrator.
 * Site markup knowledge lives in source/nuvemmagSite.js; this module only maps
 * adapter records onto the candidate contract.
 */

import { SCRAPER_CONFIG } from '../config.js';
import { normalizeSourceDate } from '../dateUtils.js';
import { RSS_URL, extractListingCandidates, parseRssFeed } from '../source/nuvemmagSite.js';

export const SCRAPER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Fetches a page as text with the scraper User-Agent (redirects are followed).
 * @param {string} url
 * @returns {Promise<string>}
 * @throws {Error} on network failure or a non-2xx status.
 */
export async function fetchPageText(url) {
  const response = await fetch(url, { headers: { 'User-Agent': SCRAPER_USER_AGENT } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export function buildDiscoveryCandidate({ url, title = '', rawDate = '', category, source, confidence }) {
  const dateAssessment = normalizeSourceDate(rawDate, {
    source,
    confidence,
  });

  return {
    url,
    title: String(title || '').trim(),
    category,
    rawDate: rawDate || '',
    normalizedDate: dateAssessment.normalizedDate,
    dateSource: dateAssessment.dateSource,
    dateConfidence: dateAssessment.dateConfidence,
    datePriority: dateAssessment.datePriority,
    dateStatus: dateAssessment.dateStatus,
    dateAssessment,
  };
}

function getCandidateCompletenessScore(candidate) {
  return (candidate?.title ? 2 : 0) + (candidate?.rawDate ? 1 : 0);
}

/** Exact publish time for ISO dates (listing/RSS); 0 for relative or missing dates. */
function getCandidateTimestamp(candidate) {
  const time = Date.parse(candidate.rawDate);
  return Number.isNaN(time) ? 0 : time;
}

function sortDiscoveryCandidates(a, b) {
  return (
    (b.datePriority - a.datePriority) ||
    (getCandidateTimestamp(b) - getCandidateTimestamp(a)) ||
    (getCandidateCompletenessScore(b) - getCandidateCompletenessScore(a)) ||
    a.url.localeCompare(b.url)
  );
}

/**
 * Merges candidate lists, keeping the most complete candidate per URL, newest first.
 * Candidate URLs are canonical (normalized by the site adapter), so they are the merge key.
 * @param {...Array<object>} candidateSets
 * @returns {Array<object>}
 */
export function mergeDiscoveryCandidates(...candidateSets) {
  const merged = new Map();

  for (const set of candidateSets) {
    for (const candidate of set || []) {
      if (!candidate?.url) continue;
      const existing = merged.get(candidate.url);
      if (!existing || getCandidateCompletenessScore(candidate) > getCandidateCompletenessScore(existing)) {
        merged.set(candidate.url, candidate);
      }
    }
  }

  return [...merged.values()].sort(sortDiscoveryCandidates);
}

/**
 * Merged candidates capped at MAX_ARTICLES_PER_CATEGORY.
 * @param {...Array<object>} candidateSets
 * @returns {Array<object>}
 */
export function selectCategoryCandidates(...candidateSets) {
  return mergeDiscoveryCandidates(...candidateSets).slice(0, SCRAPER_CONFIG.MAX_ARTICLES_PER_CATEGORY);
}

function sourceCategoryOf(categoryTag) {
  return SCRAPER_CONFIG.CATEGORIES.find(category => category.tag === categoryTag)?.sourceCategory ?? null;
}

/**
 * Listing records that belong to the category. Records without a category are kept;
 * if the site renames its display categories (nothing matches), every record is kept.
 */
function filterListingByCategory(records, sourceCategory) {
  if (!sourceCategory) return records;
  const matching = records.filter(record => !record.category || record.category === sourceCategory);
  const anyDatedMatch = matching.some(record => record.publishedAt);
  const anyDated = records.some(record => record.publishedAt);
  if (anyDated && !anyDatedMatch) {
    console.warn(`  ⚠️ No listing record is labelled "${sourceCategory}"; keeping all ${records.length} record(s).`);
    return records;
  }
  return matching;
}

/**
 * Discovery candidates from a category listing page.
 * RSC records carry an ISO publish date (source `category_rsc`, high confidence);
 * plain DOM links are undated (source `category_dom_link`, low confidence).
 * @param {string} html - Listing page HTML.
 * @param {string} categoryTag - SCRAPER_CONFIG category tag.
 * @returns {Array<object>} Candidates sorted newest first.
 */
export function listingDiscoveryCandidates(html, categoryTag) {
  const records = filterListingByCategory(extractListingCandidates(html), sourceCategoryOf(categoryTag));
  return records.map(record => buildDiscoveryCandidate({
    url: record.url,
    title: record.title,
    rawDate: record.publishedAt || '',
    category: categoryTag,
    source: record.publishedAt ? 'category_rsc' : 'category_dom_link',
    confidence: record.publishedAt ? 'high' : 'low',
  })).sort(sortDiscoveryCandidates);
}

/**
 * Discovery candidates from RSS entries labelled with the category's NuvemMag name.
 * Entries of other (or unknown) categories are skipped: they are discovered by their own category.
 * @param {Array<{url: string, title: string, publishedAt: string|null, category: string|null}>} entries
 * @param {string} categoryTag - SCRAPER_CONFIG category tag.
 * @returns {Array<object>}
 */
export function rssDiscoveryCandidates(entries, categoryTag) {
  const sourceCategory = sourceCategoryOf(categoryTag);
  if (!sourceCategory) return [];
  return entries
    .filter(entry => entry.category === sourceCategory)
    .map(entry => buildDiscoveryCandidate({
      url: entry.url,
      title: entry.title,
      rawDate: entry.publishedAt || '',
      category: categoryTag,
      source: 'rss',
      confidence: entry.publishedAt ? 'high' : 'low',
    }));
}

/**
 * Fetches and parses the site RSS feed once; later calls reuse the parsed entries.
 * A failed fetch is not cached, so the next category retries it.
 */
export class RssFeedCache {
  #entries = null;

  /** @returns {Promise<Array<object>>} Parsed RSS entries, or [] when the feed is unavailable. */
  async getEntries() {
    if (this.#entries) return this.#entries;
    try {
      this.#entries = parseRssFeed(await fetchPageText(RSS_URL));
      console.log(`  📰 RSS feed: ${this.#entries.length} item(s)`);
      return this.#entries;
    } catch (error) {
      console.warn(`  ⚠️ RSS feed unavailable: ${error.message}`);
      return [];
    }
  }
}
