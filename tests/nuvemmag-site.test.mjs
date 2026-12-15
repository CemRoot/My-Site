import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import * as cheerio from 'cheerio';
import {
  SITE_ORIGIN,
  RSS_URL,
  CONTENT_SELECTORS,
  GENERIC_SELECTOR_LABEL,
  categoryListingUrl,
  isArticleUrl,
  normalizeArticleUrl,
  extractRscArticles,
  extractListingCandidates,
  parseRssFeed,
  extractArticleFromHtml,
} from '../scripts/lib/scraper/source/nuvemmagSite.js';

const FIXTURES = new URL('./fixtures/nuvemmag/', import.meta.url);
const readFixture = (path) => readFileSync(new URL(path, FIXTURES), 'utf8');
const listFixtures = (dir) => readdirSync(new URL(dir, FIXTURES)).filter((name) => name.endsWith('.html'));

const isValidDate = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const CHROME_TEXTS = ['Haberi Dinle', 'Kaydet', 'Odak Modu', 'Hızlı Tepki', 'Haber Etiketleri', 'Okur Yorumları', 'Kısa Özet', 'Kaynak:'];

/** Category fixture → RSC display name of that category. */
const CATEGORY_NAMES = {
  'bilim-ve-dunya': 'Bilim ve Dünya',
  gundem: 'Gündem',
  surdurulebilirlik: 'Sürdürülebilirlik',
  teknoloji: 'Teknoloji',
  'yapay-zeka': 'Yapay Zeka',
  'yapay-zeka-page-2': 'Yapay Zeka',
  'yapay-zeka-uygulamalari': 'Yapay Zeka Uygulamaları',
};

/** Ground truth read straight from the fixture markup, independent of the module under test. */
function describeArticleFixture(html) {
  const $ = cheerio.load(html);
  const $body = $('.rich-prose').first();
  const iframeSrcs = $body.find('iframe').toArray().map((iframe) => $(iframe).attr('src') || '');
  return {
    heading: $('h1').first().text().replace(/\s+/g, ' ').trim(),
    publishedTime: $('meta[property="article:published_time"]').attr('content'),
    sourceHref: $('a').filter((_, a) => /^\s*Kaynak:/.test($(a).text())).first().attr('href') || null,
    youtubeIds: iframeSrcs.map((src) => /youtube\.com\/embed\/([\w-]{11})/.exec(src)?.[1]).filter(Boolean),
    tweetIds: iframeSrcs.map((src) => /platform\.twitter\.com\/embed\/Tweet\.html\?id=(\d+)/.exec(src)?.[1]).filter(Boolean),
  };
}

// ─── Constants & URLs ───

test('site constants', () => {
  assert.equal(SITE_ORIGIN, 'https://nuvemmag.com');
  assert.equal(RSS_URL, 'https://nuvemmag.com/rss.xml');
  assert.equal(CONTENT_SELECTORS[0], '.rich-prose');
  assert.ok(CONTENT_SELECTORS.includes('.content__post--article'));
  assert.equal(categoryListingUrl('yapay-zeka'), 'https://nuvemmag.com/kategori/yapay-zeka');
});

const URL_CASES = [
  ['relative slug', '/openai-da-buyume-alarmi', 'https://nuvemmag.com/openai-da-buyume-alarmi'],
  ['absolute slug', 'https://nuvemmag.com/openai-da-buyume-alarmi', 'https://nuvemmag.com/openai-da-buyume-alarmi'],
  ['www host', 'https://www.nuvemmag.com/openai-da-buyume-alarmi', 'https://nuvemmag.com/openai-da-buyume-alarmi'],
  ['trailing slash', 'https://nuvemmag.com/openai-da-buyume-alarmi/', 'https://nuvemmag.com/openai-da-buyume-alarmi'],
  ['query and hash', '/openai-da-buyume-alarmi?utm_source=x#yorumlar', 'https://nuvemmag.com/openai-da-buyume-alarmi'],
  ['legacy /post/', 'https://nuvemmag.com/post/openai-da-buyume-alarmi/', 'https://nuvemmag.com/openai-da-buyume-alarmi'],
  ['percent-encoded slug', '/canva-cora-%EF%BF%BD-azaltmak', 'https://nuvemmag.com/canva-cora-%EF%BF%BD-azaltmak'],
  ['kategori listing', '/kategori/yapay-zeka', null],
  ['legacy category listing', 'https://nuvemmag.com/category/yapay-zeka/', null],
  ['tag listing', '/etiket/UBTECH', null],
  ['hakkimizda', '/hakkimizda', null],
  ['kunye', '/kunye', null],
  ['sozluk', '/sozluk', null],
  ['araclar', '/araclar', null],
  ['bulten', '/bulten', null],
  ['sayfa', '/sayfa', null],
  ['upload asset', '/uploads/nuvemmag-haber-kapak-b7z7oia.webp', null],
  ['og image api', '/api/og?slug=openai-da-buyume-alarmi', null],
  ['home page', 'https://nuvemmag.com/', null],
  ['external domain', 'https://www.theverge.com/news/1055729', null],
  ['mailto', 'mailto:info@nuvemmag.com', null],
  ['empty', '', null],
  ['undefined', undefined, null],
];

test('URL: isArticleUrl / normalizeArticleUrl table', () => {
  for (const [label, href, expected] of URL_CASES) {
    assert.equal(normalizeArticleUrl(href), expected, label);
    assert.equal(isArticleUrl(href), expected !== null, label);
  }
});

test('URL: relative links resolve against the given base', () => {
  assert.equal(isArticleUrl('openai-da-buyume-alarmi', 'https://nuvemmag.com/kategori/'), false);
  assert.equal(isArticleUrl('../openai-da-buyume-alarmi', 'https://nuvemmag.com/kategori/x'), true);
  assert.equal(isArticleUrl('/openai-da-buyume-alarmi', 'https://example.com'), false);
});

// ─── Article pages ───

for (const file of listFixtures('article/').filter((name) => name !== '_404.html')) {
  const html = readFixture(`article/${file}`);
  const url = `${SITE_ORIGIN}/${file.replace(/\.html$/, '')}`;

  test(`article ${file}`, () => {
    const truth = describeArticleFixture(html);
    const article = extractArticleFromHtml(html, url);
    assert.ok(article, 'article should be extracted');
    assert.ok(article.title);
    assert.equal(article.title, truth.heading);
    assert.equal(article.selectorUsed, '.rich-prose');
    assert.ok(article.contentMarkdown.length > 300, `markdown length ${article.contentMarkdown.length}`);
    assert.ok(article.contentHtml.length > 0);
    assert.ok(article.description);
    assert.match(article.image, /^https:\/\/nuvemmag\.com\/api\/og\?slug=/);
    assert.ok(isValidDate(article.rawDate));
    assert.equal(article.rawDate, truth.publishedTime);

    for (const chrome of CHROME_TEXTS) {
      assert.ok(!article.contentMarkdown.includes(chrome), `markdown leaked "${chrome}"`);
    }
    assert.ok(!/\]\(\/(?!\/)/.test(article.contentMarkdown), 'no internal relative links');
    assert.ok(!article.contentMarkdown.includes('/uploads/'), 'no internal images');

    if (truth.sourceHref) {
      assert.equal(article.originalSource, truth.sourceHref);
    }
    if (article.originalSource) {
      assert.match(article.originalSource, /^https?:\/\//);
      assert.ok(!new URL(article.originalSource).hostname.endsWith('nuvemmag.com'));
    }

    for (const id of truth.youtubeIds) assert.ok(article.contentMarkdown.includes(`[[EMBED:YOUTUBE:${id}]]`), id);
    for (const id of truth.tweetIds) assert.ok(article.contentMarkdown.includes(`[[EMBED:TWEET:${id}]]`), id);
    assert.ok(!/<iframe/i.test(article.contentMarkdown));
  });
}

test('fixtures cover YouTube and X iframes', () => {
  const all = listFixtures('article/').map((file) => describeArticleFixture(readFixture(`article/${file}`)));
  assert.ok(all.some((fixture) => fixture.youtubeIds.length > 0));
  assert.ok(all.some((fixture) => fixture.tweetIds.length > 0));
});

test('article: 404 page returns null', () => {
  assert.equal(extractArticleFromHtml(readFixture('article/_404.html'), `${SITE_ORIGIN}/sayfa`), null);
});

test('article: empty input returns null', () => {
  assert.equal(extractArticleFromHtml('', `${SITE_ORIGIN}/x`), null);
});

const LONG_PARAGRAPH = 'Bu paragraf, genel geri dönüş seçicisinin metin yoğunluğunu ölçebilmesi için yeterince uzun bir haber metni içeriyor. '.repeat(3);

test('article: generic fallback picks the text-dense block', () => {
  const html = `<html><head><meta property="article:published_time" content="2026-12-01T10:00:00Z"></head><body>
    <h1>Genel Başlık</h1>
    <article>
      <div class="toolbar"><button>Haberi Dinle</button><p>Kısa</p></div>
      <div class="body-x"><p>${LONG_PARAGRAPH}</p><h2>Ara Başlık</h2><p>${LONG_PARAGRAPH}</p></div>
    </article></body></html>`;
  const article = extractArticleFromHtml(html, `${SITE_ORIGIN}/genel-baslik`);
  assert.equal(article.selectorUsed, GENERIC_SELECTOR_LABEL);
  assert.equal(article.title, 'Genel Başlık');
  assert.equal(article.rawDate, '2026-12-01T10:00:00Z');
  assert.ok(article.contentMarkdown.includes('**Ara Başlık**'));
  assert.ok(!article.contentMarkdown.includes('Haberi Dinle'));
});

test('article: generic fallback rejects pages without enough text', () => {
  const html = '<html><body><h1>Boş</h1><main><p>Çok kısa bir metin.</p></main></body></html>';
  assert.equal(extractArticleFromHtml(html, `${SITE_ORIGIN}/bos`), null);
});

test('article: legacy WordPress markup and markdown conventions', () => {
  const html = `<html><head>
      <meta property="og:title" content="Eski Haber – NuvemMag">
      <script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","datePublished":"2025-05-05T08:00:00+03:00"}]}</script>
    </head><body>
    <div class="content__post--article">
      <p>${LONG_PARAGRAPH} <strong>kalın</strong> <em>italik</em> <a href="https://example.com/a">dış link</a> <a href="https://nuvemmag.com/baska-haber">iç link</a> <a href="/etiket/x">etiket</a></p>
      <h3>Alt Başlık</h3>
      <ul><li>Birinci</li><li>İkinci</li></ul>
      <ol><li>Bir</li><li>İki</li></ol>
      <blockquote>Alıntı satırı</blockquote>
      <figure><img src="https://cdn.example.com/x.jpg" alt="Dış görsel"></figure>
      <figure><img src="https://nuvemmag.com/uploads/ic.webp" alt="İç görsel"></figure>
      <img src="/uploads/ic2.webp" alt="İç görsel 2">
      <figure class="wp-block-embed-youtube"><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe></figure>
      <div data-embed="twitter"><iframe src="https://platform.twitter.com/embed/Tweet.html?id=123456789&amp;theme=dark"></iframe></div>
      <p>Kaynak: <a href="https://source.example.org/haber">Örnek Kaynak</a></p>
      <div class="geo-reaction-bar">Hızlı Tepki</div>
    </div></body></html>`;
  const article = extractArticleFromHtml(html, `${SITE_ORIGIN}/eski-haber`);
  const md = article.contentMarkdown;
  assert.equal(article.selectorUsed, '.content__post--article');
  assert.equal(article.title, 'Eski Haber');
  assert.equal(article.rawDate, '2025-05-05T08:00:00+03:00');
  assert.equal(article.originalSource, 'https://source.example.org/haber');
  assert.ok(md.includes('**kalın**') && md.includes('*italik*'));
  assert.ok(md.includes('[dış link](https://example.com/a)'));
  assert.ok(md.includes('iç link') && !md.includes('](https://nuvemmag.com'));
  assert.ok(md.includes('etiket') && !md.includes('](/etiket'));
  assert.ok(md.includes('**Alt Başlık**'));
  assert.ok(md.includes('• Birinci') && md.includes('• İkinci'));
  assert.ok(md.includes('1. Bir') && md.includes('2. İki'));
  assert.ok(md.includes('> Alıntı satırı'));
  assert.ok(md.includes('![Dış görsel](https://cdn.example.com/x.jpg)'));
  assert.ok(!md.includes('İç görsel'));
  assert.ok(md.includes('[[EMBED:YOUTUBE:dQw4w9WgXcQ]]'));
  assert.ok(md.includes('[[EMBED:TWEET:123456789]]'));
  assert.ok(!md.includes('Kaynak') && !md.includes('Hızlı Tepki'));
});

test('article: RSC record supplies date and source when the document lacks them', () => {
  const record = { title: 'RSC Haber', publishedAt: '2026-12-11T14:47:16+03:00', sourceUrl: 'https://rsc.example.com/s', slug: 'rsc-haber' };
  const payload = `0:["$","div",null,{"article":${JSON.stringify(record)}}]\n`;
  const html = `<html><body><h1>RSC Haber</h1><article><div class="rich-prose"><p>${LONG_PARAGRAPH}</p></div></article>
    <script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  const article = extractArticleFromHtml(html, `${SITE_ORIGIN}/rsc-haber`);
  assert.equal(article.rawDate, record.publishedAt);
  assert.equal(article.originalSource, record.sourceUrl);
});

// ─── Listing pages ───

for (const file of listFixtures('category/')) {
  const html = readFixture(`category/${file}`);
  const categoryName = CATEGORY_NAMES[file.replace(/\.html$/, '')];

  test(`category ${file}`, () => {
    const articles = extractRscArticles(html);
    assert.ok(articles.length >= 3, `found ${articles.length}`);
    for (const article of articles) {
      assert.ok(isArticleUrl(article.url), article.url);
      assert.equal(article.url, `${SITE_ORIGIN}/${article.slug}`);
      assert.ok(isValidDate(article.publishedAt), `${article.url} ${article.publishedAt}`);
      assert.ok(article.title);
      assert.ok(article.category);
    }
    assert.equal(new Set(articles.map((a) => a.url)).size, articles.length);

    const candidates = extractListingCandidates(html);
    const dated = candidates.filter((candidate) => candidate.publishedAt);
    assert.ok(dated.length >= 3);
    assert.ok(candidates.every((candidate) => isArticleUrl(candidate.url)));
    assert.ok(dated.every((candidate) => isValidDate(candidate.publishedAt)));
    assert.equal(new Set(candidates.map((c) => c.url)).size, candidates.length);

    const filtered = extractListingCandidates(html, { categoryName });
    const filteredDated = filtered.filter((candidate) => candidate.publishedAt);
    assert.ok(filteredDated.length >= 3);
    assert.ok(filteredDated.length < dated.length, 'other-category records are dropped');
    assert.ok(filtered.every((candidate) => candidate.category === null || candidate.category === categoryName));
    assert.ok(filteredDated.every((candidate) => candidate.category === categoryName));
  });
}

test('listing: RSC objects are parsed regardless of key order', () => {
  const records = [
    { slug: 'birinci-haber', publishedAt: '2026-12-15T13:18:02.936Z', title: 'Birinci', category: 'Teknoloji' },
    { category: 'Gündem', title: 'İkinci', meta: { views: 3 }, publishedAt: '2026-12-11T14:47:16+03:00', slug: 'ikinci-haber' },
  ];
  const payload = `5:["$","$L2f",null,{"initialArticles":${JSON.stringify(records)}}]\n`;
  const html = `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;
  assert.deepEqual(extractRscArticles(html).map((a) => [a.slug, a.category]), [
    ['birinci-haber', 'Teknoloji'],
    ['ikinci-haber', 'Gündem'],
  ]);
});

test('listing: category filter keeps uncategorized RSC records', () => {
  const records = [
    { slug: 'kategorisiz-haber', publishedAt: '2026-12-15T10:00:00Z', title: 'Kategorisiz' },
    { slug: 'teknoloji-haberi', publishedAt: '2026-12-15T09:00:00Z', title: 'Teknoloji', category: 'Teknoloji' },
    { slug: 'gundem-haberi', publishedAt: '2026-12-15T08:00:00Z', title: 'Gündem', category: 'Gündem' },
  ];
  const payload = `5:["$","$L2f",null,{"initialArticles":${JSON.stringify(records)}}]\n`;
  const html = `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;
  assert.deepEqual(
    extractListingCandidates(html, { categoryName: 'Teknoloji' }).map((c) => c.slug),
    ['kategorisiz-haber', 'teknoloji-haberi'],
  );
});

test('listing: DOM links are an undated fallback without RSC data', () => {
  const html = `<a href="/haber-bir">Haber Bir</a><a href="/haber-bir/">tekrar</a>
    <a href="/kategori/gundem">Gündem</a><a href="https://nuvemmag.com/haber-iki">Haber İki</a>`;
  assert.deepEqual(extractListingCandidates(html).map((c) => [c.url, c.title, c.publishedAt]), [
    ['https://nuvemmag.com/haber-bir', 'Haber Bir', null],
    ['https://nuvemmag.com/haber-iki', 'Haber İki', null],
  ]);
});

// ─── RSS ───

const rssItems = parseRssFeed(readFixture('rss.xml'));

test('rss: parses all 50 items with unique urls', () => {
  assert.equal(rssItems.length, 50);
  assert.equal(new Set(rssItems.map((item) => item.url)).size, 50);
});

rssItems.forEach((item, index) => {
  test(`rss item ${index + 1}: complete entry`, () => {
    assert.ok(isArticleUrl(item.url), item.url);
    assert.ok(item.title);
    assert.ok(isValidDate(item.publishedAt));
    assert.equal(item.publishedAt, new Date(item.publishedAt).toISOString());
    assert.match(item.contentHtml, /<p>/);
  });
});

test('rss: empty or invalid input yields no items', () => {
  assert.deepEqual(parseRssFeed(''), []);
  assert.deepEqual(parseRssFeed('<rss><channel><item><link>https://example.com/x</link></item></channel></rss>'), []);
});

test('listing: malformed RSC payload is ignored', () => {
  const payload = '{"slug":"yarim-kalan","publishedAt":"2026-12-01';
  const html = `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;
  assert.deepEqual(extractRscArticles(html), []);
});
