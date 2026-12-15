/**
 * Scraper integration tests: CheerioScraper, FirecrawlScraper and ScraperRouter run against the
 * saved nuvemmag.com fixtures through a stubbed global `fetch` (no network).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

// database.js builds a Supabase client and FirecrawlScraper a Groq client at import/construct time.
process.env.SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.GROQ_PARSER_API_KEY ||= 'test-groq-key';

const {
  SITE_ORIGIN,
  RSS_URL,
  categoryListingUrl,
  isArticleUrl,
  normalizeArticleUrl,
  extractRscArticles,
  parseRssFeed,
} = await import('../scripts/lib/scraper/source/nuvemmagSite.js');
const { SCRAPER_CONFIG } = await import('../scripts/lib/scraper/config.js');
const { extractSlugFromUrl } = await import('../scripts/lib/scraper/database.js');
const { CheerioScraper } = await import('../scripts/lib/scraper/scrapers/CheerioScraper.js');
const { FirecrawlScraper } = await import('../scripts/lib/scraper/scrapers/FirecrawlScraper.js');
const { ScraperRouter } = await import('../scripts/lib/scraper/scrapers/ScraperRouter.js');
const preflight = await import('../scripts/ci/preflight-url-utils.mjs');

const FIXTURES = new URL('./fixtures/nuvemmag/', import.meta.url);
const readFixture = (path) => readFileSync(new URL(path, FIXTURES), 'utf8');
const ARTICLE_SLUGS = readdirSync(new URL('article/', FIXTURES))
  .filter((name) => name.endsWith('.html') && !name.startsWith('_'))
  .map((name) => name.replace(/\.html$/, ''));
const NOT_FOUND_HTML = readFixture('article/_404.html');
const RSS_XML = readFixture('rss.xml');
const RSS_ENTRIES = parseRssFeed(RSS_XML);

const FIRECRAWL_SCRAPE_URL = 'https://api.firecrawl.dev/v2/scrape';
const CHROME_TEXTS = ['Haberi Dinle', 'Kaydet', 'Odak Modu', 'Hızlı Tepki', 'Haber Etiketleri', 'Okur Yorumları', 'Kısa Özet', 'Kaynak:'];
const DETAIL_KEYS = [
  'title', 'description', 'content', 'image', 'date', 'rawDate', 'normalizedDate', 'dateSource',
  'dateConfidence', 'dateAssessment', 'sourceUrl', 'originalSource', 'slug', 'selectorUsed',
].sort();
const DISPLAY_DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;

const articleUrl = (slug) => `${SITE_ORIGIN}/${slug}`;

// ─── fetch stub ───

/** Site page for a URL: fixture HTML, or null (→ 404). */
function sitePage(url) {
  if (url === RSS_URL) return RSS_XML;
  const { pathname } = new URL(url);
  const category = /^\/kategori\/([a-z0-9-]+)$/.exec(pathname)?.[1];
  if (category) {
    const path = new URL(`category/${category}.html`, FIXTURES);
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  }
  const slug = pathname.slice(1);
  return ARTICLE_SLUGS.includes(slug) ? readFixture(`article/${slug}.html`) : null;
}

function siteResponse(url) {
  const body = sitePage(url);
  return body === null ? new Response(NOT_FOUND_HTML, { status: 404 }) : new Response(body, { status: 200 });
}

/** Firecrawl v2 /scrape: wraps the requested page in `{success, data: {rawHtml, markdown, metadata}}`. */
function firecrawlResponse(request) {
  const body = sitePage(request.url);
  return Response.json({
    success: true,
    data: {
      rawHtml: body ?? NOT_FOUND_HTML,
      ...(request.formats.includes('markdown') ? { markdown: '' } : {}),
      metadata: { sourceURL: request.url, statusCode: body === null ? 404 : 200 },
    },
  });
}

/**
 * Installs a fetch stub serving the fixtures. `overrides` can replace the Firecrawl or site handler.
 * @returns {{siteRequests: string[], firecrawlRequests: object[]}}
 */
function installFetch(t, overrides = {}) {
  const calls = { siteRequests: [], firecrawlRequests: [] };
  const firecrawl = overrides.firecrawl ?? firecrawlResponse;
  const site = overrides.site ?? siteResponse;
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input);
    if (url === FIRECRAWL_SCRAPE_URL) {
      const request = JSON.parse(init.body);
      calls.firecrawlRequests.push(request);
      return firecrawl(request);
    }
    calls.siteRequests.push(url);
    return site(url);
  });
  return calls;
}

function silenceConsole(t) {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
}

function groqStub(content) {
  const calls = [];
  return {
    calls,
    chat: {
      completions: {
        create: async (params) => {
          calls.push(params);
          return { choices: [{ message: { content } }] };
        },
      },
    },
  };
}

const failingGroq = {
  chat: { completions: { create: async () => { throw new Error('Groq must not be called'); } } },
};

function newFirecrawlScraper() {
  const scraper = new FirecrawlScraper('fc-test-key');
  scraper.groqParser = failingGroq;
  return scraper;
}

/** URLs a category may legitimately yield: its own (or uncategorized) listing records and RSS items. */
function allowedUrlsFor(category) {
  const listing = extractRscArticles(readFixture(`category/${category.slug}.html`))
    .filter((record) => !record.category || record.category === category.sourceCategory);
  const rss = RSS_ENTRIES.filter((entry) => entry.category === category.sourceCategory);
  return new Set([...listing, ...rss].map((item) => item.url));
}

function assertCandidateList(candidates, category) {
  assert.ok(candidates.length > 0, `${category.slug}: no candidates`);
  assert.ok(candidates.length <= SCRAPER_CONFIG.MAX_ARTICLES_PER_CATEGORY, `${category.slug}: cap exceeded`);
  assert.equal(new Set(candidates.map((c) => c.url)).size, candidates.length, `${category.slug}: duplicate URLs`);
  const allowed = allowedUrlsFor(category);
  for (const candidate of candidates) {
    assert.equal(candidate.url, normalizeArticleUrl(candidate.url), `non-canonical URL ${candidate.url}`);
    assert.ok(allowed.has(candidate.url), `${category.slug}: foreign-category URL ${candidate.url}`);
    assert.equal(candidate.category, category.tag);
    assert.ok(candidate.title, `untitled candidate ${candidate.url}`);
    assert.ok(['category_rsc', 'rss'].includes(candidate.dateSource), candidate.dateSource);
    assert.equal(candidate.dateConfidence, 'high');
    assert.match(candidate.normalizedDate, DISPLAY_DATE_RE);
    assert.ok(!Number.isNaN(Date.parse(candidate.rawDate)), `rawDate ${candidate.rawDate}`);
    assert.equal(candidate.dateAssessment.normalizedDate, candidate.normalizedDate);
    assert.equal(typeof candidate.datePriority, 'number');
    assert.ok(candidate.dateStatus);
  }
  for (let i = 1; i < candidates.length; i++) {
    const [previous, current] = [candidates[i - 1], candidates[i]];
    assert.ok(previous.datePriority >= current.datePriority, 'not sorted by date priority');
    if (previous.datePriority === current.datePriority) {
      assert.ok(Date.parse(previous.rawDate) >= Date.parse(current.rawDate), 'not sorted newest first');
    }
  }
}

function assertArticleResult(article, slug) {
  assert.ok(article, `${slug}: null result`);
  assert.deepEqual(Object.keys(article).sort(), DETAIL_KEYS);
  assert.equal(article.selectorUsed, '.rich-prose');
  assert.equal(article.sourceUrl, articleUrl(slug));
  assert.equal(article.slug, slug);
  assert.ok(article.title && !/nuvemmag/i.test(article.title), `title "${article.title}"`);
  assert.ok(article.description && !/\bNuvemMag\b/.test(article.description));
  assert.ok(article.content.length > 500, `${slug}: content only ${article.content.length} chars`);
  for (const chrome of CHROME_TEXTS) {
    assert.ok(!article.content.includes(chrome), `${slug}: content leaked "${chrome}"`);
  }
  assert.ok(!/https?:\/\/(?:www\.)?nuvemmag\.com/i.test(article.content), `${slug}: content links back to NuvemMag`);
  assert.ok(!Number.isNaN(Date.parse(article.rawDate)), `${slug}: rawDate ${article.rawDate}`);
  assert.match(article.normalizedDate, DISPLAY_DATE_RE);
  assert.equal(article.date, article.normalizedDate);
  assert.equal(article.dateSource, 'detail_metadata');
  assert.equal(article.dateConfidence, 'high');
  assert.equal(article.dateAssessment.normalizedDate, article.normalizedDate);
  assert.match(article.originalSource, /^https?:\/\//);
  assert.match(article.image, /^https:\/\//);
}

// ─── config ───

test('config: every category lists /kategori/<slug> and names its NuvemMag display category', () => {
  assert.equal(SCRAPER_CONFIG.CATEGORIES.length, 6);
  for (const category of SCRAPER_CONFIG.CATEGORIES) {
    assert.equal(category.url, categoryListingUrl(category.slug));
    assert.match(category.url, /^https:\/\/nuvemmag\.com\/kategori\/[a-z-]+$/);
    const records = extractRscArticles(readFixture(`category/${category.slug}.html`));
    assert.ok(
      records.some((record) => record.category === category.sourceCategory),
      `${category.slug}: no listing record labelled "${category.sourceCategory}"`,
    );
  }
  assert.equal(SCRAPER_CONFIG.CATEGORY_ARCHIVE_MAX_PAGES, 1);
});

test('extractSlugFromUrl handles canonical, trailing-slash, legacy /post/ and post-prefixed slugs', () => {
  assert.equal(extractSlugFromUrl('https://nuvemmag.com/openai-da-buyume'), 'openai-da-buyume');
  assert.equal(extractSlugFromUrl('https://nuvemmag.com/openai-da-buyume/'), 'openai-da-buyume');
  assert.equal(extractSlugFromUrl('https://nuvemmag.com/post/openai-da-buyume/'), 'openai-da-buyume');
  assert.equal(extractSlugFromUrl('https://nuvemmag.com/postgresql-18-cikti'), 'postgresql-18-cikti');
  assert.equal(extractSlugFromUrl('not a url'), null);
});

// ─── CheerioScraper: category lists ───

for (const category of SCRAPER_CONFIG.CATEGORIES) {
  test(`CheerioScraper.scrapeArticleList: ${category.slug}`, async (t) => {
    silenceConsole(t);
    const calls = installFetch(t);
    const candidates = await new CheerioScraper().scrapeArticleList(category.url, category.tag);
    assertCandidateList(candidates, category);
    assert.deepEqual(calls.siteRequests, [category.url, RSS_URL]);
  });
}

test('CheerioScraper merges RSS items of the same category and skips other categories', async (t) => {
  silenceConsole(t);
  const category = SCRAPER_CONFIG.CATEGORIES.find((c) => c.tag === 'Tech');
  // Listing unavailable → only RSS can contribute.
  installFetch(t, { site: (url) => (url === RSS_URL ? new Response(RSS_XML) : new Response('', { status: 503 })) });
  const candidates = await new CheerioScraper().scrapeArticleList(category.url, category.tag);
  const expected = RSS_ENTRIES.filter((entry) => entry.category === category.sourceCategory);
  assert.ok(expected.length > 0);
  assert.equal(candidates.length, Math.min(expected.length, SCRAPER_CONFIG.MAX_ARTICLES_PER_CATEGORY));
  for (const candidate of candidates) {
    assert.equal(candidate.dateSource, 'rss');
    assert.equal(candidate.dateConfidence, 'high');
    assert.ok(expected.some((entry) => entry.url === candidate.url));
  }
});

test('CheerioScraper fetches the RSS feed once per instance across categories', async (t) => {
  silenceConsole(t);
  const calls = installFetch(t);
  const scraper = new CheerioScraper();
  for (const category of SCRAPER_CONFIG.CATEGORIES) {
    await scraper.scrapeArticleList(category.url, category.tag);
  }
  assert.equal(calls.siteRequests.filter((url) => url === RSS_URL).length, 1);
});

test('CheerioScraper retries the RSS feed after a failure and still returns listing candidates', async (t) => {
  silenceConsole(t);
  let rssFailures = 1;
  const calls = installFetch(t, {
    site: (url) => {
      if (url === RSS_URL && rssFailures-- > 0) return new Response('', { status: 500 });
      return siteResponse(url);
    },
  });
  const scraper = new CheerioScraper();
  const [first, second] = SCRAPER_CONFIG.CATEGORIES;
  const firstCandidates = await scraper.scrapeArticleList(first.url, first.tag);
  assert.ok(firstCandidates.length > 0);
  assert.ok(firstCandidates.every((c) => c.dateSource === 'category_rsc'));
  await scraper.scrapeArticleList(second.url, second.tag);
  assert.equal(calls.siteRequests.filter((url) => url === RSS_URL).length, 2);
});

test('CheerioScraper returns [] when neither the listing nor the RSS feed is reachable', async (t) => {
  silenceConsole(t);
  installFetch(t, { site: () => new Response('', { status: 503 }) });
  const [category] = SCRAPER_CONFIG.CATEGORIES;
  assert.deepEqual(await new CheerioScraper().scrapeArticleList(category.url, category.tag), []);
});

test('CheerioScraper keeps every listing record for a tag without a configured category', async (t) => {
  silenceConsole(t);
  installFetch(t);
  const url = categoryListingUrl('yapay-zeka');
  const candidates = await new CheerioScraper().scrapeArticleList(url, 'Unknown Tag');
  assert.equal(candidates.length, SCRAPER_CONFIG.MAX_ARTICLES_PER_CATEGORY);
  assert.ok(candidates.every((c) => c.dateSource === 'category_rsc' && c.category === 'Unknown Tag'));
});

test('CheerioScraper keeps all listing records when none carries the configured display name', async (t) => {
  silenceConsole(t);
  installFetch(t);
  // The yapay-zeka listing holds only "Yapay Zeka"/"Gündem" records, never "Bilim ve Dünya".
  const candidates = await new CheerioScraper().scrapeArticleList(categoryListingUrl('yapay-zeka'), 'Science');
  const listing = candidates.filter((c) => c.dateSource === 'category_rsc');
  assert.ok(listing.length > 0, 'renamed site categories must not empty the listing');
  assert.ok(candidates.every((c) => c.category === 'Science'));
});

// ─── CheerioScraper: article details ───

for (const slug of ARTICLE_SLUGS) {
  test(`CheerioScraper.scrapeArticleDetails: ${slug}`, async (t) => {
    silenceConsole(t);
    installFetch(t);
    assertArticleResult(await new CheerioScraper().scrapeArticleDetails(articleUrl(slug)), slug);
  });
}

test('CheerioScraper keeps body embeds as tokens', async (t) => {
  silenceConsole(t);
  installFetch(t);
  const scraper = new CheerioScraper();
  const youtube = await scraper.scrapeArticleDetails(articleUrl('cinli-i-nsansi-robotlar-maden-kurtarma-tatbikatinda-gorev-aldi'));
  assert.ok(youtube.content.includes('[[EMBED:YOUTUBE:lKEU4cPfdQc]]'));
  const tweet = await scraper.scrapeArticleDetails(articleUrl('uma-nin-robot-eli-parmaklarinda-motor-olmadan-32-kilo-kaldiriyor'));
  assert.ok(tweet.content.includes('[[EMBED:TWEET:2130597336459931746]]'));
});

test('CheerioScraper.scrapeArticleDetails returns null for a 404 page', async (t) => {
  silenceConsole(t);
  installFetch(t);
  assert.equal(await new CheerioScraper().scrapeArticleDetails(articleUrl('bu-haber-yok')), null);
});

test('CheerioScraper.scrapeArticleDetails falls back to the article URL when no source link exists', async (t) => {
  silenceConsole(t);
  installFetch(t);
  const slug = 'nvidianin-cine-verdigi-gizli-soz-abd-kongresi-sorusturma-baslatti';
  const article = await new CheerioScraper().scrapeArticleDetails(articleUrl(slug));
  assert.equal(article.originalSource, articleUrl(slug));
});

// ─── FirecrawlScraper ───

test('FirecrawlScraper.scrapeArticleList parses raw HTML exactly like the Cheerio scraper', async (t) => {
  silenceConsole(t);
  const calls = installFetch(t);
  const firecrawl = newFirecrawlScraper();
  const cheerio = new CheerioScraper();
  for (const category of SCRAPER_CONFIG.CATEGORIES) {
    const candidates = await firecrawl.scrapeArticleList(category.url, category.tag);
    assertCandidateList(candidates, category);
    assert.deepEqual(
      candidates.map((c) => c.url),
      (await cheerio.scrapeArticleList(category.url, category.tag)).map((c) => c.url),
    );
  }
  assert.equal(calls.firecrawlRequests.length, SCRAPER_CONFIG.CATEGORIES.length);
  for (const request of calls.firecrawlRequests) {
    assert.ok(request.formats.includes('rawHtml'));
    assert.equal(request.maxAge, 0);
  }
});

test('FirecrawlScraper.scrapeArticleList falls back to Groq only when raw HTML has no candidates', async (t) => {
  silenceConsole(t);
  installFetch(t, {
    firecrawl: () => Response.json({ success: true, data: { rawHtml: '<html></html>', markdown: 'x'.repeat(500) } }),
  });
  const scraper = new FirecrawlScraper('fc-test-key');
  scraper.groqParser = groqStub(JSON.stringify([
    { url: '/yeni-bir-haber', title: 'Yeni Bir Haber', date: '3 saat önce' },
    { url: 'https://nuvemmag.com/kategori/teknoloji', title: 'Teknoloji' },
    { url: 'https://example.com/elsewhere', title: 'Elsewhere' },
  ]));
  const category = SCRAPER_CONFIG.CATEGORIES.find((c) => c.tag === 'Tech');
  const candidates = await scraper.scrapeArticleList(category.url, category.tag);
  assert.equal(scraper.groqParser.calls.length, 1);
  const ai = candidates.filter((c) => c.dateSource === 'category_ai');
  assert.deepEqual(ai.map((c) => c.url), [articleUrl('yeni-bir-haber')]);
  assert.equal(ai[0].category, 'Tech');
  assert.ok(candidates.filter((c) => c.dateSource !== 'category_ai').every((c) => c.dateSource === 'rss'));
});

test('FirecrawlScraper.scrapeArticleList returns [] (router falls back) when the listing is unusable', async (t) => {
  silenceConsole(t);
  const [category] = SCRAPER_CONFIG.CATEGORIES;
  installFetch(t, { firecrawl: () => Response.json({ success: true, data: { rawHtml: '', markdown: '' } }) });
  assert.deepEqual(await newFirecrawlScraper().scrapeArticleList(category.url, category.tag), []);
});

test('FirecrawlScraper.scrapeArticleList returns [] on a non-retryable Firecrawl error', async (t) => {
  silenceConsole(t);
  const [category] = SCRAPER_CONFIG.CATEGORIES;
  installFetch(t, { firecrawl: () => new Response('bad request', { status: 400 }) });
  assert.deepEqual(await newFirecrawlScraper().scrapeArticleList(category.url, category.tag), []);
});

test('FirecrawlScraper throws a credit-exhaustion error on HTTP 402', async (t) => {
  silenceConsole(t);
  installFetch(t, { firecrawl: () => new Response('Insufficient credits', { status: 402 }) });
  const scraper = newFirecrawlScraper();
  await assert.rejects(scraper.scrapeArticleDetails(articleUrl(ARTICLE_SLUGS[0])), (error) => {
    assert.equal(error.statusCode, 402);
    assert.ok(scraper.isFirecrawlExhausted(error, error.statusCode));
    return true;
  });
});

test('FirecrawlScraper.scrapeArticleDetails matches the Cheerio result for every article with one rawHtml request', async (t) => {
  silenceConsole(t);
  const calls = installFetch(t);
  const firecrawl = newFirecrawlScraper();
  const cheerio = new CheerioScraper();
  for (const slug of ARTICLE_SLUGS) {
    const article = await firecrawl.scrapeArticleDetails(articleUrl(slug));
    assertArticleResult(article, slug);
    assert.deepEqual(article, await cheerio.scrapeArticleDetails(articleUrl(slug)));
  }
  assert.equal(calls.firecrawlRequests.length, ARTICLE_SLUGS.length);
  for (const request of calls.firecrawlRequests) {
    assert.deepEqual(request.formats, ['rawHtml']);
    assert.equal(request.includeTags, undefined);
  }
});

test('FirecrawlScraper.scrapeArticleDetails uses Firecrawl metadata when the page lacks a value', async (t) => {
  silenceConsole(t);
  const slug = 'openai-da-buyume-alarmi-gelir-hedefleri-tutmadi';
  const html = readFixture(`article/${slug}.html`).replace(/<meta property="og:image" [^>]*>/, '');
  installFetch(t, {
    firecrawl: () => Response.json({
      success: true,
      data: { rawHtml: html, metadata: { ogImage: 'https://cdn.example.com/cover.jpg' } },
    }),
  });
  const article = await newFirecrawlScraper().scrapeArticleDetails(articleUrl(slug));
  assert.equal(article.image, 'https://cdn.example.com/cover.jpg');
});

test('FirecrawlScraper.scrapeArticleDetails returns null for a 404 page or a response without raw HTML', async (t) => {
  silenceConsole(t);
  const scraper = newFirecrawlScraper();
  installFetch(t);
  assert.equal(await scraper.scrapeArticleDetails(articleUrl('bu-haber-yok')), null);
  globalThis.fetch.mock.restore();
  installFetch(t, { firecrawl: () => Response.json({ success: true, data: { markdown: '# Başlık' } }) });
  assert.equal(await scraper.scrapeArticleDetails(articleUrl(ARTICLE_SLUGS[0])), null);
});

// ─── ScraperRouter ───

test('ScraperRouter falls back to Cheerio when Firecrawl returns no article', async (t) => {
  silenceConsole(t);
  const slug = ARTICLE_SLUGS[0];
  const calls = installFetch(t, { firecrawl: () => Response.json({ success: true, data: {} }) });
  const router = new ScraperRouter('fc-test-key');
  const article = await router.scrapeArticleDetails(articleUrl(slug));
  assertArticleResult(article, slug);
  assert.equal(calls.firecrawlRequests.length, 1);
  assert.deepEqual(calls.siteRequests, [articleUrl(slug)]);
  assert.equal(router.getActiveScraperName(), 'firecrawl');
});

test('ScraperRouter retries a legacy /post/ URL at its canonical address', async (t) => {
  silenceConsole(t);
  const slug = ARTICLE_SLUGS[1];
  installFetch(t);
  const router = new ScraperRouter('fc-test-key');
  router.firecrawl.groqParser = failingGroq;
  const article = await router.scrapeArticleDetails(`${SITE_ORIGIN}/post/${slug}`);
  assertArticleResult(article, slug);
});

test('ScraperRouter falls back to Cheerio for a category Firecrawl cannot scrape', async (t) => {
  silenceConsole(t);
  const category = SCRAPER_CONFIG.CATEGORIES[2];
  installFetch(t, { firecrawl: () => new Response('bad request', { status: 400 }) });
  const router = new ScraperRouter('fc-test-key');
  assertCandidateList(await router.scrapeArticleList(category.url, category.tag), category);
});

test('ScraperRouter switches to Cheerio for good once Firecrawl credits run out', async (t) => {
  silenceConsole(t);
  const calls = installFetch(t, { firecrawl: () => new Response('Insufficient credits', { status: 402 }) });
  const router = new ScraperRouter('fc-test-key');
  const [first, second] = ARTICLE_SLUGS;
  assertArticleResult(await router.scrapeArticleDetails(articleUrl(first)), first);
  assert.ok(router.isFirecrawlExhausted());
  assert.equal(router.getActiveScraperName(), 'cheerio');
  assertArticleResult(await router.scrapeArticleDetails(articleUrl(second)), second);
  assert.equal(calls.firecrawlRequests.length, 1);
});

// ─── preflight URL helpers ───

test('preflight helpers re-export the adapter URL rules', () => {
  assert.equal(preflight.isArticleUrl, isArticleUrl);
  assert.equal(preflight.normalizeArticleUrl, normalizeArticleUrl);
});

test('preflight extractArticleUrlsFromHtml resolves relative links and skips non-article pages', () => {
  const html = `
    <a href="/yeni-bir-haber">Haber</a>
    <a href="/yeni-bir-haber?ref=home#top">Aynı haber</a>
    <a href="https://nuvemmag.com/post/eski-haber/">Eski</a>
    <a href="/kategori/teknoloji">Teknoloji</a>
    <a href="/hakkimizda">Hakkımızda</a>
    <a href="/uploads/kapak.webp">Kapak</a>
    <a href="https://example.com/baska-site">Başka</a>`;
  assert.deepEqual(preflight.extractArticleUrlsFromHtml(html), [
    articleUrl('yeni-bir-haber'),
    articleUrl('eski-haber'),
  ]);
});

for (const category of SCRAPER_CONFIG.CATEGORIES) {
  test(`preflight extractArticleUrlsFromHtml: ${category.slug} listing, newest first`, () => {
    const html = readFixture(`category/${category.slug}.html`);
    const urls = preflight.extractArticleUrlsFromHtml(html);
    assert.ok(urls.length >= 50, `${category.slug}: only ${urls.length} URLs`);
    assert.equal(new Set(urls).size, urls.length);
    assert.ok(urls.every((url) => url === normalizeArticleUrl(url) && !url.endsWith('/')));
    const publishedAt = new Map(extractRscArticles(html).map((record) => [record.url, Date.parse(record.publishedAt)]));
    const datedTimes = urls.filter((url) => publishedAt.has(url)).map((url) => publishedAt.get(url));
    for (let i = 1; i < datedTimes.length; i++) assert.ok(datedTimes[i - 1] >= datedTimes[i]);
  });
}
