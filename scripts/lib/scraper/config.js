/**
 * Centralized configuration for the news scraper pipeline.
 */

import { env } from '../config.js';
import { categoryListingUrl } from './source/nuvemmagSite.js';

export const SCRAPER_CONFIG = {
  /**
   * `sourceCategory` is the category's display name on NuvemMag; it matches the
   * `category` field of listing (RSC) records and RSS items.
   */
  CATEGORIES: [
    { name: 'AI Applications', slug: 'yapay-zeka-uygulamalari', sourceCategory: 'Yapay Zeka Uygulamaları', url: categoryListingUrl('yapay-zeka-uygulamalari'), tag: 'AI Applications' },
    { name: 'Artificial Intelligence', slug: 'yapay-zeka', sourceCategory: 'Yapay Zeka', url: categoryListingUrl('yapay-zeka'), tag: 'AI' },
    { name: 'Technology', slug: 'teknoloji', sourceCategory: 'Teknoloji', url: categoryListingUrl('teknoloji'), tag: 'Tech' },
    { name: 'Agenda', slug: 'gundem', sourceCategory: 'Gündem', url: categoryListingUrl('gundem'), tag: 'News' },
    { name: 'Sustainability', slug: 'surdurulebilirlik', sourceCategory: 'Sürdürülebilirlik', url: categoryListingUrl('surdurulebilirlik'), tag: 'Sustainability' },
    { name: 'Science & World', slug: 'bilim-ve-dunya', sourceCategory: 'Bilim ve Dünya', url: categoryListingUrl('bilim-ve-dunya'), tag: 'Science' },
  ],
  FIRECRAWL_API_KEY: env.FIRECRAWL_API_KEY,
  GROQ_API_KEY: env.GROQ_API_KEY,
  GROQ_PARSER_API_KEY: env.GROQ_PARSER_API_KEY,
  /**
   * Rows taken from each category list (newest first on NuvemMag). Increased to
   * 25 to reduce the chance of missing recent articles when a category has many
   * same-day posts.
   */
  MAX_ARTICLES_PER_CATEGORY: 25,
  /**
   * Number of listing pages fetched per category. Kept at 1: the Next.js site's
   * `?page=2` returns the same HTML as page 1 (pagination is client-side), and
   * each listing already embeds ~60 dated articles in its RSC payload.
   */
  CATEGORY_ARCHIVE_MAX_PAGES: 1,
  /**
   * Publish/discovery dates older than this (calendar days) are skipped — aligns
   * with "top of feed" scraping. Widened to 5 days so articles missed in a
   * previous run (due to the discovery cap) are still picked up on the next pass.
   */
  MAX_RECENT_PUBLISH_DAYS: 5,
  TRANSLATION_DELAY: 1000,
  RATE_LIMIT_DELAY: 10000,
  MAX_ARTICLES_PER_RUN: 50,
  MAX_RETRIES: 2,
  MAX_CONSECUTIVE_FAILURES: 3,
};

// Groq model ids live in lib/groqModels.js so that every id the project calls —
// scraper, LinkedIn digest and site chat alike — is enumerable by the pre-run
// availability gate and overridable by an environment variable. They are
// re-exported here so existing importers keep working unchanged.
export {
  GROQ_PRIMARY_MODEL,
  GROQ_FALLBACK_MODEL,
  GROQ_LAST_RESORT_MODEL,
  GROQ_ENHANCEMENT_MODEL,
  GROQ_FAST_MODEL,
  GROQ_PARSER_MODEL,
  GROQ_MODEL_TIERS,
} from '../../../lib/groqModels.js';

export const OLLAMA_PRIMARY_MODEL = 'deepseek-v4-pro:cloud';
export const OLLAMA_API_KEY = env.OLLAMA_API_KEY;
