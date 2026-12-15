/**
 * Firecrawl-based scraper.
 * Fetches pages through the Firecrawl API (raw HTML) and parses them with the
 * NuvemMag site adapter; Groq parses the listing markdown only as a last resort.
 */

import Groq from 'groq-sdk';
import { BaseScraper } from './BaseScraper.js';
import { SCRAPER_CONFIG, GROQ_PARSER_MODEL } from '../config.js';
import { buildArticleResult } from './articleResult.js';
import {
  RssFeedCache,
  buildDiscoveryCandidate,
  listingDiscoveryCandidates,
  mergeDiscoveryCandidates,
  rssDiscoveryCandidates,
  selectCategoryCandidates,
} from './discovery.js';
import { extractArticleFromHtml, normalizeArticleUrl } from '../source/nuvemmagSite.js';

const FIRECRAWL_SCRAPE_URL = 'https://api.firecrawl.dev/v2/scrape';
const MIN_AI_MARKDOWN_CHARS = 200;

function splitMarkdownIntoChunks(markdown, maxChars = 7000) {
  if (markdown.length <= maxChars) return [markdown];

  const lines = markdown.split('\n');
  const chunks = [];
  let current = '';

  for (const line of lines) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length > maxChars && current) {
      chunks.push(current);
      current = line;
      continue;
    }

    if (line.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }

      for (let index = 0; index < line.length; index += maxChars) {
        chunks.push(line.slice(index, index + maxChars));
      }
      continue;
    }

    current = next;
  }

  if (current) chunks.push(current);
  return chunks;
}

export class FirecrawlScraper extends BaseScraper {
  constructor(apiKey) {
    super('FirecrawlScraper');
    this.apiKey = apiKey;
    // maxRetries lets the SDK auto-retry transient Groq connection drops
    // ("Premature close") with exponential backoff before AI listing parsing gives up.
    this.groqParser = new Groq({
      apiKey: SCRAPER_CONFIG.GROQ_PARSER_API_KEY,
      maxRetries: 4,
      timeout: 90000,
    });
    this.rssFeed = new RssFeedCache();
  }

  isAvailable() {
    return !!this.apiKey;
  }

  isFirecrawlExhausted(error, statusCode) {
    if (statusCode === 402) return true;
    const msg = String(error?.message || error || '').toLowerCase();
    if (statusCode === 429 && (msg.includes('credits') || msg.includes('quota'))) return true;
    if (msg.includes('insufficient credits') || msg.includes('credit limit')) return true;
    return false;
  }

  async _fetchWithRetry(url, options, context = '') {
    const maxRetries = SCRAPER_CONFIG.MAX_RETRIES;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        if (attempt > 1) console.log(`  🔄 Retry ${attempt - 1}/${maxRetries - 1} for ${context}...`);
        const response = await fetch(url, options);

        if (response.ok) return { success: true, response };

        const status = response.status;
        const body = await response.text().catch(() => '');

        if (status === 402 || (status === 429 && (body.includes('credits') || body.includes('quota')))) {
          const err = new Error(`Firecrawl ${status}: ${body.substring(0, 200)}`);
          err.statusCode = status;
          throw err;
        }

        if (![408, 500, 502, 503].includes(status) || attempt === maxRetries) {
          return { success: false, status, response: { text: () => Promise.resolve(body) } };
        }

        const delay = 3000 * attempt;
        console.log(`  ⚠️  ${status} error on ${context}, retry in ${delay / 1000}s...`);
        await new Promise(r => setTimeout(r, delay));
      } catch (error) {
        if (this.isFirecrawlExhausted(error, error.statusCode)) throw error;
        if (attempt === maxRetries) return { success: false, error: error.message };
        const delay = 3000 * attempt;
        console.log(`  ⚠️  Network error on ${context}, retry in ${delay / 1000}s...`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
    return { success: false, error: 'Max retries exceeded' };
  }

  /**
   * One Firecrawl /scrape request.
   * @returns {Promise<{ok: true, data: object}|{ok: false, error: string|number}>}
   */
  async _scrapePage(url, options, context) {
    const result = await this._fetchWithRetry(
      FIRECRAWL_SCRAPE_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ url, maxAge: 0, ...options }),
      },
      context
    );

    if (!result.success) {
      return { ok: false, error: result.status || result.error };
    }

    const payload = await result.response.json();
    return { ok: true, data: payload?.data || {} };
  }

  // ─── Category list scraping ───

  /**
   * Listing candidates are parsed deterministically from Firecrawl's raw HTML. Returns [] when the
   * listing cannot be scraped or parsed so ScraperRouter falls back to the Cheerio scraper.
   */
  async scrapeArticleList(categoryUrl, categoryTag) {
    console.log(`\n📂 [Firecrawl] Scraping category: ${categoryTag} from ${categoryUrl}`);

    const page = await this._scrapePage(
      categoryUrl,
      { formats: ['rawHtml', 'markdown'], onlyMainContent: true, waitFor: 2000 },
      `category ${categoryTag}`
    );
    if (!page.ok) {
      console.error(`  ❌ Failed to scrape category: ${page.error}`);
      return [];
    }

    let listingCandidates = listingDiscoveryCandidates(page.data.rawHtml || '', categoryTag);
    console.log(`  📄 Listing: ${listingCandidates.length} candidate(s) from raw HTML`);

    if (listingCandidates.length === 0) {
      listingCandidates = await this._parseArticlesWithAI(page.data.markdown || '', categoryTag) || [];
    }
    if (listingCandidates.length === 0) {
      console.log(`  ⚠️ No articles extracted from the category listing.`);
      return [];
    }

    const rssCandidates = rssDiscoveryCandidates(await this.rssFeed.getEntries(), categoryTag);
    const selected = selectCategoryCandidates(listingCandidates, rssCandidates);
    console.log(`  📊 Using ${selected.length} articles (listing: ${listingCandidates.length}, RSS: ${rssCandidates.length})`);
    return selected;
  }

  /** Last-resort listing parser for when the raw HTML yields no candidates (e.g. markup change). */
  async _parseArticlesWithAI(markdown, categoryTag) {
    if (markdown.length < MIN_AI_MARKDOWN_CHARS) {
      console.error(`  ❌ No listing markdown for AI parsing (${markdown.length} chars)`);
      return null;
    }
    console.log(`  🤖 Raw HTML yielded no candidates; using AI to parse article list for ${categoryTag}...`);

    try {
      const markdownChunks = splitMarkdownIntoChunks(markdown, 7000);
      const extractedCandidates = [];

      for (const [index, markdownChunk] of markdownChunks.entries()) {
        const chunkCandidates = await this._parseArticlesWithAIChunk(
          markdownChunk,
          categoryTag,
          index + 1,
          markdownChunks.length
        );

        if (chunkCandidates?.length) {
          extractedCandidates.push(...chunkCandidates);
        }
      }

      const processed = mergeDiscoveryCandidates(extractedCandidates);
      if (processed.length === 0) {
        throw new Error('AI response did not contain any valid article candidates');
      }

      console.log(`  ✅ AI extracted ${processed.length} unique articles across ${markdownChunks.length} chunk(s)`);
      return processed;
    } catch (error) {
      console.error(`  ❌ AI parsing failed: ${error.message}`);
      return null;
    }
  }

  async _parseArticlesWithAIChunk(markdownForAi, categoryTag, chunkIndex, chunkCount) {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const completion = await this.groqParser.chat.completions.create({
          model: GROQ_PARSER_MODEL,
          messages: [
            {
              role: 'system',
              content: `You are a web scraping assistant. Extract article information from Turkish tech news markdown.

CRITICAL URL PATTERNS:
- Article format: https://nuvemmag.com/article-slug-here (a single path segment; links may be relative, e.g. /article-slug-here)
- Do NOT include category URLs like /kategori/...
- Do NOT include utility pages: /hakkimizda, /kunye, /gizlilik, /iletisim, /bulten, /araclar, /sozluk
- ONLY include actual news article URLs

DATE FORMATS to recognize:
- Absolute: "16 Aralık 2025", "17 Aralık 2024"
- Relative: "3 gün önce", "11 saat önce", "1 hafta önce", "2 ay önce", "bugün", "dün"

RULES:
1. Extract article URLs (NOT category or utility URLs)
2. Extract publication date (absolute or relative format)
3. Return ONLY a valid JSON array — no extra text, no markdown fences
4. If no articles found, return: []

Output JSON:
[{"url": "https://nuvemmag.com/article-slug", "title": "Article title", "date": "3 gün önce"}]

IMPORTANT:
- Extract every visible article in this markdown chunk.
- Keep URLs unique.
- Output must be parseable JSON with no trailing commas.`,
            },
            {
              role: 'user',
              content: `Extract all article URLs, titles, and dates from chunk ${chunkIndex}/${chunkCount} of this Turkish tech news category page. Return ONLY a JSON array.\n\n${markdownForAi}`,
            },
          ],
          temperature: 0.1,
          max_tokens: 3000,
        });

        const response = completion.choices[0]?.message?.content || '[]';
        let jsonStr = response;
        const jsonMatch = response.match(/\[[\s\S]*\]/);
        if (jsonMatch) jsonStr = jsonMatch[0];

        // Sanitize for invalid unicode escapes and control chars
        jsonStr = jsonStr.replace(/\\u(?![0-9a-fA-F]{4})/g, "\\\\u");
        jsonStr = jsonStr.replace(/[\u0000-\u001F]/g, "");

        const articles = JSON.parse(jsonStr);
        if (!Array.isArray(articles)) throw new Error('AI response is not an array');

        const processed = [];
        for (const article of articles) {
          const url = normalizeArticleUrl(article.url);
          if (!url) continue;

          processed.push(buildDiscoveryCandidate({
            url,
            title: article.title,
            rawDate: article.date || '',
            category: categoryTag,
            source: 'category_ai',
            confidence: article.date ? 'medium' : 'low',
          }));
        }

        return mergeDiscoveryCandidates(processed);
      } catch (error) {
        const message = String(error?.message || error);
        const isRateLimited = /rate limit|rate_limit_exceeded|please try again in/i.test(message);
        // Transient Groq/network drops (undici "Premature close", socket resets,
        // aborted requests, gateway errors) should be retried rather than
        // immediately giving up on the chunk.
        const isTransientNetwork = /premature close|econnreset|socket hang up|network|fetch failed|terminated|aborted|ETIMEDOUT|502|503|504/i.test(message);

        if ((isRateLimited || isTransientNetwork) && attempt < maxAttempts) {
          let retryDelayMs;
          if (isRateLimited) {
            const retryMatch = message.match(/Please try again in\s+([\d.]+)s/i);
            retryDelayMs = Math.max(2000, Math.ceil((Number.parseFloat(retryMatch?.[1] || '3') + 1) * 1000));
          } else {
            retryDelayMs = 2000 * attempt; // linear backoff: 2s, 4s
          }
          const reason = isRateLimited ? 'rate-limited' : 'transient network error';
          console.log(
            `  ⏳ AI chunk ${chunkIndex}/${chunkCount} ${reason}; retrying in ${(retryDelayMs / 1000).toFixed(0)}s ` +
            `(attempt ${attempt + 1}/${maxAttempts})`
          );
          await new Promise(resolve => setTimeout(resolve, retryDelayMs));
          continue;
        }

        console.error(`  ⚠️ AI chunk ${chunkIndex}/${chunkCount} failed: ${message}`);
        return [];
      }
    }
  }

  // ─── Article detail scraping ───

  async scrapeArticleDetails(url) {
    console.log(`   🔍 [Firecrawl] Scraping article: ${url}`);

    const page = await this._scrapePage(
      url,
      { formats: ['rawHtml'], waitFor: 3000 },
      `article ${url.split('/').pop()}`
    );
    if (!page.ok) {
      console.error(`   ❌ Failed to scrape article: ${page.error}`);
      return null;
    }

    const { rawHtml, metadata = {} } = page.data;
    if (!rawHtml) {
      console.error(`   ❌ No raw HTML in Firecrawl response`);
      return null;
    }

    return buildArticleResult(extractArticleFromHtml(rawHtml, url), url, {
      rawDate: metadata.date || metadata.publishDate || metadata['article:published_time'] || '',
      image: metadata['og:image'] || metadata.ogImage || metadata.image || '',
      description: metadata.description || metadata['og:description'] || '',
    });
  }
}
