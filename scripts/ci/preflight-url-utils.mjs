/**
 * URL helpers shared by tech-news-preflight (and tests). No side effects on import.
 * NuvemMag URL rules live in the site adapter; this module only re-exposes them.
 */

import {
  extractListingCandidates,
  isArticleUrl,
  normalizeArticleUrl,
} from '../lib/scraper/source/nuvemmagSite.js';

export { isArticleUrl, normalizeArticleUrl };

function publishedTime(candidate) {
  return candidate.publishedAt ? Date.parse(candidate.publishedAt) : -Infinity;
}

/**
 * Canonical article URLs found on a listing page (relative or absolute links and the
 * embedded RSC records), newest first; undated links follow in page order.
 * @param {string} html
 * @returns {string[]}
 */
export function extractArticleUrlsFromHtml(html) {
  return extractListingCandidates(html)
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => (publishedTime(b.candidate) - publishedTime(a.candidate)) || (a.index - b.index))
    .map(({ candidate }) => candidate.url);
}
