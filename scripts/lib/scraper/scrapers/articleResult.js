/**
 * Turns the NuvemMag adapter's article extraction into the scraper detail result,
 * so every scraper returns the same shape and applies the same leak cleanup.
 */

import { hasSourceSocialLeak } from '../../../embeds/cleanMarkdownEmbeds.js';
import { normalizeSourceDate } from '../dateUtils.js';
import { extractSlugFromUrl, generateSlug } from '../database.js';
import { SITE_ORIGIN } from '../source/nuvemmagSite.js';

const SITE_HOSTNAME = new URL(SITE_ORIGIN).hostname;
const URL_IN_TEXT_RE = /(https?:\/\/[^\s)>]+)/ig;
const EMBED_TOKEN_RE = /\[\[EMBED:[A-Z]+:[^\]]+\]\]/g;
const TITLE_SITE_SUFFIX_RE = /\s*[–—-]\s*NuvemMag\s*$/i;
const SITE_NAME_RE = /\bNuvemMag\b/gi;
const MIN_DESCRIPTION_PARAGRAPH_CHARS = 50;
const MAX_DESCRIPTION_CHARS = 300;

/** Widget/footer text that marks the end of the article body; everything after it is dropped. */
const CONTENT_END_MARKERS = [
  /\n+Post Views\s*:\s*\d+/i,
  /\n+What (?:is|do) (?:your|you think about)/i,
  /\n+(?:We value your privacy|We use cookies)/i,
  /\n+Notifications?\s*\n/i,
  /\n+Related Topics\s*\n/i,
  /\n+Similar Articles\s*\n/i,
  /\n+Show Comments/i,
  /\n+No more articles/i,
  /\n+(?:Log\s*in|Sign\s*in|Login)\s*\n/i,
  /\n+\d+\s+(?:I liked it|I am applauding)/i,
  /\n+CustomizeDeclineAccept/i,
  /\n+NecessaryAlways Active/i,
];

function hasSiteDomain(line) {
  for (const [url] of line.matchAll(URL_IN_TEXT_RE)) {
    try {
      const hostname = new URL(url).hostname.toLowerCase();
      if (hostname === SITE_HOSTNAME || hostname.endsWith(`.${SITE_HOSTNAME}`)) return true;
    } catch { /* skip */ }
  }
  return false;
}

/** Drops lines that link back to NuvemMag or leak its social profiles/widgets. */
function removeSourceLeakLines(markdown) {
  return markdown
    .split('\n')
    .filter(line => {
      const trimmed = line.trim();
      return !trimmed || !(hasSiteDomain(trimmed) || hasSourceSocialLeak(trimmed));
    })
    .join('\n');
}

function trimAtContentEnd(markdown) {
  const endIndexes = CONTENT_END_MARKERS
    .map(marker => marker.exec(markdown)?.index ?? -1)
    .filter(index => index > 0);
  if (endIndexes.length === 0) return markdown;
  const endIndex = Math.min(...endIndexes);
  console.log(`   ✂️  Trimmed ${markdown.length - endIndex} trailing chars (non-article content)`);
  return markdown.slice(0, endIndex);
}

function cleanContent(markdown) {
  return trimAtContentEnd(removeSourceLeakLines(markdown))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function firstParagraph(markdown) {
  const paragraph = markdown
    .split('\n\n')
    .find(block => block.trim().length > MIN_DESCRIPTION_PARAGRAPH_CHARS && !block.startsWith('#') && !block.startsWith('[[EMBED:'));
  return paragraph ? paragraph.trim().substring(0, MAX_DESCRIPTION_CHARS) : '';
}

function logEmbeds(content) {
  const count = content.match(EMBED_TOKEN_RE)?.length ?? 0;
  if (count > 0) console.log(`   🎬 ${count} embed token(s) in content`);
}

/**
 * Builds the scraper detail result from `extractArticleFromHtml` output.
 * @param {ReturnType<import('../source/nuvemmagSite.js').extractArticleFromHtml>} extracted
 * @param {string} url - Scraped article URL.
 * @param {{rawDate?: string, image?: string, description?: string}} [fallbacks] - Values used when
 *   the page itself has none (e.g. Firecrawl metadata).
 * @returns {object|null} null when the page yielded no title or body.
 */
export function buildArticleResult(extracted, url, fallbacks = {}) {
  if (!extracted) {
    console.error(`   ❌ No article content found`);
    return null;
  }

  const title = extracted.title.replace(TITLE_SITE_SUFFIX_RE, '').trim();
  const content = cleanContent(extracted.contentMarkdown);
  if (!title || !content) {
    console.error(`   ❌ Missing required fields (title or content)`);
    return null;
  }

  const description = (extracted.description || fallbacks.description || '').replace(SITE_NAME_RE, '').trim() ||
    firstParagraph(content);
  const rawDate = extracted.rawDate || fallbacks.rawDate || '';
  const dateAssessment = normalizeSourceDate(rawDate, {
    source: 'detail_metadata',
    confidence: rawDate ? 'high' : 'low',
  });

  logEmbeds(content);
  console.log(`   ✅ Scraped: "${title.substring(0, 60)}..." (${content.length} chars, ${extracted.selectorUsed})`);

  return {
    title,
    description: description || title,
    content,
    image: extracted.image || fallbacks.image || '',
    date: dateAssessment.normalizedDate,
    rawDate,
    normalizedDate: dateAssessment.normalizedDate,
    dateSource: dateAssessment.dateSource,
    dateConfidence: dateAssessment.dateConfidence,
    dateAssessment,
    sourceUrl: url,
    originalSource: extracted.originalSource || url,
    slug: extractSlugFromUrl(url) || generateSlug(title),
    selectorUsed: extracted.selectorUsed,
  };
}
