/**
 * Cheerio-based fallback scraper.
 * Uses native fetch + the NuvemMag site adapter when Firecrawl is unavailable,
 * exhausted or returns nothing.
 */

import { BaseScraper } from './BaseScraper.js';
import { buildArticleResult } from './articleResult.js';
import {
  RssFeedCache,
  fetchPageText,
  listingDiscoveryCandidates,
  rssDiscoveryCandidates,
  selectCategoryCandidates,
} from './discovery.js';
import { extractArticleFromHtml } from '../source/nuvemmagSite.js';

export class CheerioScraper extends BaseScraper {
  constructor() {
    super('CheerioScraper');
    this.rssFeed = new RssFeedCache();
  }

  // ─── Category list scraping ───

  async scrapeArticleList(categoryUrl, categoryTag) {
    console.log(`\n📂 [Cheerio] Scraping category: ${categoryTag} from ${categoryUrl}`);

    let listingCandidates = [];
    try {
      listingCandidates = listingDiscoveryCandidates(await fetchPageText(categoryUrl), categoryTag);
      console.log(`  📄 [Cheerio] Listing: ${listingCandidates.length} candidate(s)`);
    } catch (error) {
      console.error(`  ❌ Failed to fetch category page: ${error.message}`);
    }

    const rssCandidates = rssDiscoveryCandidates(await this.rssFeed.getEntries(), categoryTag);
    const selected = selectCategoryCandidates(listingCandidates, rssCandidates);
    console.log(`  📊 [Cheerio] Using ${selected.length} articles (listing: ${listingCandidates.length}, RSS: ${rssCandidates.length})`);
    return selected;
  }

  // ─── Article detail scraping ───

  async scrapeArticleDetails(url) {
    console.log(`   🔍 [Cheerio] Scraping article: ${url}`);

    let html;
    try {
      html = await fetchPageText(url);
    } catch (error) {
      console.error(`   ❌ Failed to fetch article: ${error.message}`);
      return null;
    }

    return buildArticleResult(extractArticleFromHtml(html, url), url);
  }
}
