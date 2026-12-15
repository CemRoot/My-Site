/**
 * NuvemMag site adapter.
 * The single place that knows nuvemmag.com URLs and markup (Next.js + Tailwind,
 * with legacy WordPress selectors as fallbacks). Pure functions: no network I/O.
 */

import * as cheerio from 'cheerio';
import { htmlToTokens } from '../../../embeds/extractEmbeds.js';
import { extractAllEmbedsFromMarkdown } from '../../../embeds/extractMarkdownEmbeds.js';
import {
  replaceTikTokBlockquote,
  replaceTwitterBlockquote,
  cleanSocialEmbedRemnants,
  removeEmbedArtifactNoise,
  dedupeEmbedTokens,
} from '../../../embeds/cleanMarkdownEmbeds.js';

export const SITE_ORIGIN = 'https://nuvemmag.com';
export const RSS_URL = `${SITE_ORIGIN}/rss.xml`;

/** Article body selectors, most specific (current site) first, legacy WordPress after. */
export const CONTENT_SELECTORS = Object.freeze([
  '.rich-prose',
  '.content__post--article',
  '.geoit_entry-content',
  'article .entry-content',
]);

/** `selectorUsed` value when no CONTENT_SELECTOR matched and the text-density heuristic was used. */
export const GENERIC_SELECTOR_LABEL = 'fallback:generic';

const SITE_HOSTS = new Set(['nuvemmag.com', 'www.nuvemmag.com']);
/** `/<slug>` or legacy `/post/<slug>`; percent-encoded octets are tolerated (live feed contains some). */
const ARTICLE_PATH_RE = /^\/(?:post\/)?((?:[a-z0-9]|%[0-9a-f]{2})(?:[a-z0-9-]|%[0-9a-f]{2})*)$/i;

/** Single-segment paths that are site pages, not articles. */
const RESERVED_SLUGS = new Set([
  'hakkimizda', 'kunye', 'gizlilik', 'iletisim', 'bulten', 'araclar', 'sozluk', 'sayfa',
  'kategori', 'category', 'etiket', 'yazar', 'post', 'arama', 'ara', 'search',
  'giris', 'login', 'kayit', 'register', 'hesabim', 'profil', 'ayarlar',
  'about', 'contact', 'privacy', 'terms', 'kvkk', 'cerez', 'cookie',
  'rss', 'feed', 'sitemap', 'api', 'uploads', 'images',
]);

/** Non-body chrome: controls, ads, reactions, tags, comments and legacy WordPress widgets. */
const CHROME_SELECTOR = [
  'script', 'style', 'noscript', 'template', 'svg', 'button', 'form', 'input', 'textarea', 'select',
  'header', 'footer', 'nav', 'aside', 'ins.adsbygoogle',
  '.cky-consent-container', '.cky-modal', '.geo-reaction-wrapper', '.geo-reaction-bar',
  '.content__related-posts', '.comments-area', '.comment-respond', '.post-views',
  '.geo-notification', '.content__post--meta-social', '.content__post--article_tags',
].join(', ');

const GENERIC_CANDIDATE_SELECTOR = 'article, main';
const MIN_GENERIC_PARAGRAPH_CHARS = 200;
const TITLE_SITE_SUFFIX_RE = /\s*[–—|-]\s*NuvemMag\b.*$/i;
const SOURCE_LABEL_RE = /^\s*(?:kaynak|source)\s*:/i;
const BODY_SOURCE_LINE_RE =
  /^[>*_\s]*(?:kaynak|source|via)\s*:[*_\s]*(?:\[[^\]]*\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)\]>"']+))[^\n]*$/im;
const TWITTER_IFRAME_SELECTOR = 'iframe[src*="platform.twitter.com/embed/Tweet.html"]';
const RSC_CHUNK_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
const RSC_SLUG_KEY = '"slug":';
const RSC_OBJECT_LOOKBEHIND_CHARS = 4000;
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const CONTAINER_TAGS = new Set(['div', 'section', 'article']);

const MARKDOWN_EMBED_CLEANERS = [
  replaceTikTokBlockquote,
  replaceTwitterBlockquote,
  cleanSocialEmbedRemnants,
  extractAllEmbedsFromMarkdown,
  removeEmbedArtifactNoise,
  dedupeEmbedTokens,
];

// ─── URLs ───

/**
 * Category listing page URL.
 * @param {string} slug - Category slug, e.g. "yapay-zeka".
 * @returns {string}
 */
export function categoryListingUrl(slug) {
  return `${SITE_ORIGIN}/kategori/${String(slug).trim()}`;
}

function resolveSiteUrl(href, base) {
  const raw = String(href ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw, base);
    return SITE_HOSTS.has(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

function articleSlugOf(href, base = SITE_ORIGIN) {
  const url = resolveSiteUrl(href, base);
  if (!url) return null;
  const slug = ARTICLE_PATH_RE.exec(url.pathname.replace(/\/+$/, ''))?.[1];
  return slug && !RESERVED_SLUGS.has(slug) ? slug : null;
}

function slugOfCanonicalUrl(canonicalUrl) {
  return canonicalUrl.slice(SITE_ORIGIN.length + 1);
}

function isInternalHref(href) {
  const raw = String(href ?? '').trim();
  if (!/^(?:https?:)?\/\//i.test(raw)) return true;
  return resolveSiteUrl(raw, SITE_ORIGIN) !== null;
}

/**
 * Whether a link (relative or absolute) points at a NuvemMag article page.
 * Rejects utility pages, category/tag listings, uploads, API routes, assets and other hosts.
 * @param {string} href
 * @param {string} [base=SITE_ORIGIN] - Base URL used to resolve relative links.
 * @returns {boolean}
 */
export function isArticleUrl(href, base = SITE_ORIGIN) {
  return articleSlugOf(href, base) !== null;
}

/**
 * Canonical absolute article URL: no query, hash or trailing slash; legacy `/post/<slug>` → `/<slug>`.
 * @param {string} href
 * @param {string} [base=SITE_ORIGIN] - Base URL used to resolve relative links.
 * @returns {string|null} null when the link is not an article URL.
 */
export function normalizeArticleUrl(href, base = SITE_ORIGIN) {
  const slug = articleSlugOf(href, base);
  return slug ? `${SITE_ORIGIN}/${slug}` : null;
}

// ─── Generic helpers ───

function collapseWhitespace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function uniqueByUrl(items) {
  const seen = new Set();
  return items.filter((item) => {
    if (seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });
}

function toIsoDate(value) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

// ─── Next.js RSC payload ───

function decodeRscPayload(html) {
  return [...String(html ?? '').matchAll(RSC_CHUNK_RE)]
    .map((match) => JSON.parse(match[1]))
    .join('');
}

/** Index just past the `}` closing the object opened at `start`, or -1 if unbalanced. */
function findObjectEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth++;
    } else if (char === '}' && --depth === 0) {
      return i + 1;
    }
  }
  return -1;
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Parses the innermost JSON object that encloses the `"slug":` key at `keyIndex` (key order agnostic). */
function parseObjectEnclosing(payload, keyIndex) {
  const floor = Math.max(0, keyIndex - RSC_OBJECT_LOOKBEHIND_CHARS);
  let start = payload.lastIndexOf('{', keyIndex);
  while (start >= floor) {
    const end = findObjectEnd(payload, start);
    const parsed = end > keyIndex ? tryParseJson(payload.slice(start, end)) : null;
    if (parsed) return parsed;
    start = start > 0 ? payload.lastIndexOf('{', start - 1) : -1;
  }
  return null;
}

function toRscArticle(record) {
  if (typeof record?.slug !== 'string' || typeof record.publishedAt !== 'string') return null;
  const url = normalizeArticleUrl(`/${record.slug}`);
  if (!url || Number.isNaN(Date.parse(record.publishedAt))) return null;
  return {
    url,
    slug: slugOfCanonicalUrl(url),
    title: collapseWhitespace(record.title) || null,
    category: collapseWhitespace(record.category) || null,
    publishedAt: record.publishedAt,
    sourceUrl: record.sourceUrl || null,
    excerpt: collapseWhitespace(record.excerpt) || null,
  };
}

/**
 * Article records embedded in the page's Next.js RSC payload (`self.__next_f.push`).
 * `slug` is the URL path segment of `url` (percent-encoded when the source slug is not ASCII).
 * @param {string} html - Full page HTML.
 * @returns {Array<{url: string, slug: string, title: string|null, category: string|null,
 *   publishedAt: string, sourceUrl: string|null, excerpt: string|null}>} Unique by url, payload order.
 */
export function extractRscArticles(html) {
  const payload = decodeRscPayload(html);
  const articles = [];
  for (let keyIndex = payload.indexOf(RSC_SLUG_KEY); keyIndex !== -1; keyIndex = payload.indexOf(RSC_SLUG_KEY, keyIndex + 1)) {
    const article = toRscArticle(parseObjectEnclosing(payload, keyIndex));
    if (article) articles.push(article);
  }
  return uniqueByUrl(articles);
}

// ─── Listing discovery ───

function extractDomArticleLinks(html) {
  const $ = cheerio.load(html);
  return $('a[href]').toArray()
    .map((anchor) => {
      const $anchor = $(anchor);
      const url = normalizeArticleUrl($anchor.attr('href'));
      if (!url) return null;
      return {
        url,
        slug: slugOfCanonicalUrl(url),
        title: collapseWhitespace($anchor.text()) || collapseWhitespace($anchor.attr('title')) || null,
        category: null,
        publishedAt: null,
        sourceUrl: null,
        excerpt: null,
      };
    })
    .filter(Boolean);
}

/**
 * Article candidates from a listing page: dated RSC records first, then undated DOM links
 * not already known from the RSC payload.
 * @param {string} html - Listing page HTML.
 * @param {{categoryName?: string}} [options] - Keep only RSC records of this display category
 *   (e.g. "Yapay Zeka") or without a category; DOM links of records from other categories
 *   are excluded too.
 * @returns {Array<{url: string, slug: string, title: string|null, category: string|null,
 *   publishedAt: string|null, sourceUrl: string|null, excerpt: string|null}>}
 */
export function extractListingCandidates(html, { categoryName } = {}) {
  const rscArticles = extractRscArticles(html);
  const knownUrls = new Set(rscArticles.map((article) => article.url));
  const datedCandidates = categoryName
    ? rscArticles.filter((article) => !article.category || article.category === categoryName)
    : rscArticles;
  const undatedCandidates = extractDomArticleLinks(html).filter((link) => !knownUrls.has(link.url));
  return uniqueByUrl([...datedCandidates, ...undatedCandidates]);
}

// ─── RSS ───

function rssItemToEntry($, item) {
  const $item = $(item);
  const childText = (name) => $item.children(name).first().text().trim();
  const url = normalizeArticleUrl(childText('link')) || normalizeArticleUrl(childText('guid'));
  if (!url) return null;
  return {
    url,
    title: collapseWhitespace(childText('title')),
    publishedAt: toIsoDate(childText('pubDate')),
    description: childText('description'),
    contentHtml: childText('content\\:encoded'),
    category: childText('category') || null,
  };
}

/**
 * Parses the site RSS feed.
 * @param {string} xml - RSS 2.0 document.
 * @returns {Array<{url: string, title: string, publishedAt: string|null, description: string,
 *   contentHtml: string, category: string|null}>} publishedAt is ISO-8601 (UTC).
 */
export function parseRssFeed(xml) {
  const $ = cheerio.load(String(xml ?? ''), { xml: true });
  return $('item').toArray().map((item) => rssItemToEntry($, item)).filter(Boolean);
}

// ─── Article page: metadata ───

function metaContent($, selector) {
  return collapseWhitespace($(selector).attr('content'));
}

function readTitle($) {
  const heading = collapseWhitespace($('h1').first().text());
  if (heading) return heading;
  const fallback = metaContent($, 'meta[property="og:title"]') || collapseWhitespace($('title').text());
  return fallback.replace(TITLE_SITE_SUFFIX_RE, '').trim();
}

function findJsonLdValue(node, key) {
  if (!node || typeof node !== 'object') return null;
  if (typeof node[key] === 'string') return node[key];
  for (const child of Object.values(node)) {
    const value = findJsonLdValue(child, key);
    if (value) return value;
  }
  return null;
}

function readJsonLdDate($) {
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    const value = findJsonLdValue(tryParseJson($(script).text()), 'datePublished');
    if (value) return value;
  }
  return null;
}

function findRscArticle(html, url) {
  const slug = articleSlugOf(url);
  return slug ? extractRscArticles(html).find((article) => article.slug === slug) ?? null : null;
}

/** Reads and removes the "Kaynak: <source>" link so it never leaks into the body. */
function takeSourceLink($) {
  const $link = $('a[href]')
    .filter((_, anchor) => SOURCE_LABEL_RE.test($(anchor).text()) && !isInternalHref($(anchor).attr('href')))
    .first();
  const href = $link.attr('href') || null;
  $link.remove();
  return href;
}

// ─── Article page: body container ───

function paragraphTextLength($, element) {
  return $(element).children('p').text().trim().length;
}

function findGenericContainer($) {
  const candidates = $(GENERIC_CANDIDATE_SELECTOR).find('div, section').addBack().toArray();
  const best = candidates.reduce(
    (winner, element) => {
      const length = paragraphTextLength($, element);
      return length > winner.length ? { element, length } : winner;
    },
    { element: null, length: 0 },
  );
  return best.length >= MIN_GENERIC_PARAGRAPH_CHARS ? $(best.element) : null;
}

function findContentContainer($) {
  for (const selector of CONTENT_SELECTORS) {
    const $match = $(selector).first();
    if ($match.length) return { $container: $match, selectorUsed: selector };
  }
  const $generic = findGenericContainer($);
  return $generic ? { $container: $generic, selectorUsed: GENERIC_SELECTOR_LABEL } : null;
}

// ─── Article page: HTML → markdown ───

function tweetIdFromIframeSrc(src) {
  try {
    const id = new URL(src, SITE_ORIGIN).searchParams.get('id');
    return /^\d+$/.test(id ?? '') ? id : null;
  } catch {
    return null;
  }
}

/** Replaces X/Twitter iframes (not handled by htmlToTokens) with TWEET tokens. */
function tokenizeTwitterIframes($) {
  $(TWITTER_IFRAME_SELECTOR).each((_, iframe) => {
    const tweetId = tweetIdFromIframeSrc($(iframe).attr('src'));
    if (!tweetId) return;
    const $wrapper = $(iframe).closest('[data-embed]');
    ($wrapper.length ? $wrapper : $(iframe)).replaceWith(`\n\n[[EMBED:TWEET:${tweetId}]]\n\n`);
  });
}

function tokenizeEmbeds(contentHtml) {
  const $ = cheerio.load(contentHtml, null, false);
  tokenizeTwitterIframes($);
  return htmlToTokens($.html()).contentWithTokens;
}

function imageToMarkdown($image, fallbackAlt = '') {
  const src = $image.attr('src') || $image.attr('data-src') || '';
  if (!src || isInternalHref(src)) return '';
  return `![${$image.attr('alt') || fallbackAlt}](${src})`;
}

function linkToMarkdown($link) {
  const href = $link.attr('href') || '';
  const text = $link.text().trim();
  return !text || isInternalHref(href) ? text : `[${text}](${href})`;
}

function inlineToMarkdown($, $element) {
  return $element.contents().toArray().map((node) => {
    if (node.type === 'text') return $(node).text();
    if (node.type !== 'tag') return '';
    const $node = $(node);
    const tag = node.tagName.toLowerCase();
    const text = $node.text();
    if (tag === 'strong' || tag === 'b') return text.trim() ? `**${text}**` : '';
    if (tag === 'em' || tag === 'i') return text.trim() ? `*${text}*` : '';
    if (tag === 'a') return linkToMarkdown($node);
    if (tag === 'br') return '\n';
    return inlineToMarkdown($, $node);
  }).join('');
}

function listToMarkdown($, $list, ordered) {
  return $list.children('li').toArray()
    .map((item) => collapseWhitespace($(item).text()))
    .filter(Boolean)
    .map((text, index) => (ordered ? `${index + 1}. ${text}` : `• ${text}`))
    .join('\n\n');
}

function blockquoteToMarkdown($blockquote) {
  const text = $blockquote.text().trim();
  return text ? `> ${text.replace(/\n/g, '\n> ')}` : '';
}

function figureToMarkdown($figure) {
  const $image = $figure.find('img').first();
  return $image.length ? imageToMarkdown($image, $figure.find('figcaption').text().trim()) : '';
}

function nodeToMarkdownBlock($, node) {
  if (node.type === 'text') return $(node).text().trim();
  if (node.type !== 'tag') return '';
  const $node = $(node);
  const tag = node.tagName.toLowerCase();
  if (tag === 'p') return inlineToMarkdown($, $node).trim();
  if (HEADING_TAGS.has(tag)) {
    const text = $node.text().trim();
    return text ? `**${text}**` : '';
  }
  if (tag === 'ul' || tag === 'ol') return listToMarkdown($, $node, tag === 'ol');
  if (tag === 'blockquote') return blockquoteToMarkdown($node);
  if (tag === 'figure') return figureToMarkdown($node);
  if (tag === 'img') return imageToMarkdown($node);
  if (CONTAINER_TAGS.has(tag)) return blocksToMarkdown($, $node);
  return $node.text().trim();
}

function blocksToMarkdown($, $container) {
  return $container.contents().toArray()
    .map((node) => nodeToMarkdownBlock($, node))
    .filter(Boolean)
    .join('\n\n');
}

function htmlToMarkdown(html) {
  const $ = cheerio.load(html, null, false);
  return blocksToMarkdown($, $.root());
}

function cleanMarkdownEmbeds(markdown) {
  return MARKDOWN_EMBED_CLEANERS.reduce((current, clean) => clean(current), markdown);
}

/** Pulls a legacy in-body "Kaynak:/Source:/Via:" line out of the markdown. */
function takeBodySource(markdown) {
  const match = BODY_SOURCE_LINE_RE.exec(markdown);
  if (!match) return { bodySource: null, markdown };
  return {
    bodySource: (match[1] || match[2]).replace(/[.,;:!?]+$/, ''),
    markdown: markdown.replace(match[0], ''),
  };
}

function contentToMarkdown(contentHtml) {
  const markdown = cleanMarkdownEmbeds(htmlToMarkdown(tokenizeEmbeds(contentHtml)));
  const extracted = takeBodySource(markdown);
  return { ...extracted, markdown: extracted.markdown.replace(/\n{3,}/g, '\n\n').trim() };
}

// ─── Article page: public API ───

/**
 * Extracts an article from a NuvemMag article page.
 * Date precedence: article:published_time → JSON-LD datePublished → RSC publishedAt.
 * Source precedence: "Kaynak:" link → RSC sourceUrl → in-body "kaynak:/source:" line.
 * @param {string} html - Full page HTML.
 * @param {string} url - Page URL (used to match the page's RSC record).
 * @returns {{title: string, description: string, image: string, rawDate: string|null,
 *   contentHtml: string, contentMarkdown: string, originalSource: string|null,
 *   selectorUsed: string}|null} null when no title or body content is found (e.g. 404 pages).
 */
export function extractArticleFromHtml(html, url) {
  const $ = cheerio.load(String(html ?? ''));
  const title = readTitle($);
  const documentDate = metaContent($, 'meta[property="article:published_time"]') || readJsonLdDate($);
  const sourceLink = takeSourceLink($);

  const container = findContentContainer($);
  if (!title || !container) return null;

  const { $container, selectorUsed } = container;
  $container.find(CHROME_SELECTOR).remove();
  const contentHtml = $container.html().trim();
  const { markdown: contentMarkdown, bodySource } = contentToMarkdown(contentHtml);
  if (!contentMarkdown) return null;

  const rscArticle = documentDate && sourceLink ? null : findRscArticle(html, url);
  return {
    title,
    description: metaContent($, 'meta[property="og:description"]') || metaContent($, 'meta[name="description"]'),
    image: metaContent($, 'meta[property="og:image"]'),
    rawDate: documentDate || rscArticle?.publishedAt || null,
    contentHtml,
    contentMarkdown,
    originalSource: sourceLink || rscArticle?.sourceUrl || bodySource,
    selectorUsed,
  };
}
