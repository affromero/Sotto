import { Readability } from '@mozilla/readability';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractHtmlContent, extractHtmlFromString } from '@/lib/extractors/html';
import { WELL_STRUCTURED_HTML } from './fixtures';

// Mock logger to avoid noise
vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const HTML_WITH_TABLE = `<!DOCTYPE html>
<html>
<head><title>Data Article</title></head>
<body>
  <article>
    <h1>Revenue Report</h1>
    <p>Here is the quarterly revenue data for 2024.</p>
    <table>
      <caption>Q1-Q4 Revenue</caption>
      <thead><tr><th>Quarter</th><th>Revenue</th><th>Growth</th></tr></thead>
      <tbody>
        <tr><td>Q1</td><td>$10M</td><td>5%</td></tr>
        <tr><td>Q2</td><td>$12M</td><td>20%</td></tr>
        <tr><td>Q3</td><td>$15M</td><td>25%</td></tr>
        <tr><td>Q4</td><td>$18M</td><td>20%</td></tr>
      </tbody>
    </table>
    <p>Revenue grew significantly throughout the year.</p>
  </article>
</body>
</html>`;

const HTML_WITH_FIGURES = `<!DOCTYPE html>
<html>
<head><title>Research Paper</title></head>
<body>
  <article>
    <h1>Study Results</h1>
    <figure>
      <img src="https://example.com/images/chart1.png" alt="GDP Growth Chart" width="800" height="600">
      <figcaption>Figure 1: GDP growth over time</figcaption>
    </figure>
    <p>The chart shows steady growth.</p>
    <figure>
      <img src="https://example.com/images/chart2.jpg" alt="Population Distribution" width="600" height="400">
      <figcaption>Figure 2: Population by region</figcaption>
    </figure>
    <img src="https://example.com/icon-small.png" alt="icon" width="16" height="16">
  </article>
</body>
</html>`;

// Frameworks stream content into hidden containers, which Readability skips
const STREAMED_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>Streamed Page</title>
  <meta name="description" content="Sent before the scripts run">
</head>
<body>
  <div hidden>
    <nav>Menu</nav>
    <h2>Weekly plan</h2>
    <p>Practise with a <a href="https://example.com/partner">partner</a>.</p>
    <ul><li>Read one article</li></ul>
    <blockquote>Little and often</blockquote>
  </div>
  <script>start()</script>
</body>
</html>`;

const MINIMAL_HTML = `<html><body><p>Just a paragraph.</p></body></html>`;

const EMPTY_HTML = `<html><head><title>Empty</title></head><body></body></html>`;

const HTML_WITH_ENTITIES = `<html><body><article>
  <p>Entities: &amp; &lt;tag&gt; &quot;quotes&quot; &#39;apostrophe&#39;</p>
</article></body></html>`;

const UNICODE_HTML = `<html><body><article>
  <h1>日本語テスト</h1>
  <p>これはテストです。Ñoño español. Ünïcödé characters: €£¥</p>
</article></body></html>`;

const OG_ONLY_HTML = `<html>
<head>
  <meta property="og:title" content="OG Title Only">
  <meta property="og:description" content="OG Description Only">
  <meta property="og:site_name" content="OG Site">
</head>
<body><article><p>Some content for extraction.</p></article></body>
</html>`;

describe('html extractor', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockFetchResponse(html: string) {
    fetchSpy.mockResolvedValue(new Response(html, { headers: { 'Content-Type': 'text/html' } }));
  }

  it('extracts article content via Readability from well-structured HTML', async () => {
    mockFetchResponse(WELL_STRUCTURED_HTML);
    const result = await extractHtmlContent('https://example.com/article');

    expect(result.text).toContain('first paragraph');
    expect(result.text).toContain('bold text');
    expect(result.sourceType).toBe('html');
    expect(result.extractionMethod).toBe('readability');
  });

  it('strips nav, footer, header, aside, script, style elements', async () => {
    mockFetchResponse(WELL_STRUCTURED_HTML);
    const result = await extractHtmlContent('https://example.com/article');

    expect(result.text).not.toContain('should be stripped');
    expect(result.text).not.toContain('display: none');
    // Readability strips nav/footer/aside content
    expect(result.text).not.toContain('Related articles sidebar');
  });

  it('extracts a page with a single paragraph', async () => {
    mockFetchResponse(MINIMAL_HTML);
    const result = await extractHtmlContent('https://example.com/minimal');

    expect(result.text).toContain('Just a paragraph');
  });

  it('falls back to the page body when Readability finds no article', async () => {
    mockFetchResponse(STREAMED_HTML);
    const result = await extractHtmlContent('https://example.com/streamed');

    expect(result.extractionMethod).toBe('body-fallback');
    expect(result.title).toBe('Streamed Page');
    expect(result.description).toBe('Sent before the scripts run');
    expect(result.text).toBe(
      'Weekly plan Practise with a partner . Read one article Little and often'
    );
    expect(result.markdown.split('\n').filter((line) => line.trim())).toEqual([
      '## Weekly plan',
      'Practise with a [partner](https://example.com/partner).',
      ' - Read one article',
      '> Little and often',
    ]);
  });

  it.each([
    {
      name: 'a noscript with a tag left open',
      markup: '<noscript>Enable scripts<iframe src="/tag-manager"></noscript>',
    },
    {
      name: 'a script that mentions noscript',
      markup: '<script>const tag = "<noscript>"</script>',
    },
  ])('reads the text after $name', async ({ markup }) => {
    mockFetchResponse(
      `<html><body><main hidden>${markup}<p>Boats leave at dawn.</p></main></body></html>`
    );
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(result.text).toBe('Boats leave at dawn.');
  });

  it('reads a page rendered in shadow roots without its styles', async () => {
    mockFetchResponse(`<html><body><trail-page><template shadowrootmode="open">
      <style>:host { display: block }</style>
      <article>
        <h1><slot name="title">Walking the coast path</slot></h1>
        <p>The path follows the cliffs for two days.</p>
        <trail-label><template shadowrootmode="open">Open</template>all year</trail-label>
        <trail-stages><template shadowrootmode="open"><table>
          <tr><th>Day</th><th>Distance</th></tr>
          <tr><td>1</td><td>14 km</td></tr>
        </table></template></trail-stages>
      </article>
    </template></trail-page></body></html>`);
    const result = await extractHtmlContent('https://example.com/coast');

    expect(result.markdown).toContain('Walking the coast path');
    expect(result.markdown).toContain('The path follows the cliffs for two days.');
    expect(result.text).toContain('Open all year');
    expect(result.text).not.toContain('display');
    expect(result.tables!.map((table) => table.headers)).toEqual([['Day', 'Distance']]);
  });

  it('reads text components instead of the notice next to them', async () => {
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const story = days.map(
      (day) => `<x-text><template shadowrootmode="open"><p><slot></slot></p></template>
        On ${day} the boats leave at dawn, the harbour wakes slowly, and gulls circle the nets.
      </x-text>`
    );
    mockFetchResponse(`<html><body>
      <div>
        <x-byline><template shadowrootmode="open">
          <p class="byline">By <slot></slot></p>
        </template>Ana Ruiz</x-byline>
        ${story.join('')}
      </div>
      <div>
        <p>We use cookies to run the site, to measure visits, and to show you related pages.</p>
        <p>You can accept all of them, reject all of them, or change your mind at any time.</p>
      </div>
    </body></html>`);
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(days.filter((day) => result.text.includes(`On ${day}`))).toEqual(days);
    expect(result.author).toBeNull();
  });

  it('keeps what a component left in a template', async () => {
    mockFetchResponse(`<html><body><article><p>Install the harbour kit with npm.</p>
      <template data-astro-template="pnpm">
        <p>Or run pnpm add harbour-kit.</p>
        <table><tr><th>Flag</th></tr><tr><td>--global</td></tr></table>
      </template>
    </article></body></html>`);
    const result = await extractHtmlContent('https://example.com/install');

    expect(result.text).toBe(
      'Install the harbour kit with npm. Or run pnpm add harbour-kit. Flag --global'
    );
    expect(result.markdown).toContain('Or run pnpm add harbour-kit.');
    expect(result.tables!.map((table) => table.headers)).toEqual([['Flag']]);
  });

  it('finds no words in an app shell whose template only holds its styles', async () => {
    mockFetchResponse(`<html><body><div id="root"></div>
      <svg><template></template></svg>
      <template><style>.card { color: red }</style><script>start()</script></template>
    </body></html>`);
    const result = await extractHtmlContent('https://example.com/app');

    expect(result.text).toBe('');
    expect(result.wordCount).toBe(0);
  });

  it('leaves out the styles of a component inside an article', async () => {
    mockFetchResponse(`<html><body><article><p>The path follows the cliffs for two days.</p>
      <trail-tip><template shadowrootmode="open"><style>.tip { color: teal }</style>
        <p>Bring water.</p>
      </template></trail-tip>
    </article></body></html>`);
    const result = await extractHtmlContent('https://example.com/coast');

    expect(result.extractionMethod).toBe('readability');
    expect(result.text).toBe('The path follows the cliffs for two days. Bring water.');
  });

  it('reads the main part when a component has nothing for its article', async () => {
    mockFetchResponse(`<html><body><div hidden>
      <x-story><template shadowrootmode="open"><article><slot></slot></article></template></x-story>
      <main><p>Boats leave at dawn.</p></main>
    </div></body></html>`);
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(result.extractionMethod).toBe('body-fallback');
    expect(result.text).toBe('Boats leave at dawn.');
  });

  it('reads what lies in thousands of nested templates', async () => {
    const depth = 3000;
    mockFetchResponse(`<html><body><article><p>Boats leave</p>
      ${'<template>'.repeat(depth)}at dawn.${'</template>'.repeat(depth)}
    </article></body></html>`);
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(result.text).toBe('Boats leave at dawn.');
  });

  it('keeps the rest of a text file that names the tags of a component', async () => {
    mockFetchResponse(`# Components

      A file has one \`<template>\` block, one \`<script>\` block and one \`<style>\` block.
      Give every component a name of two words.`);
    const result = await extractHtmlContent('https://example.com/components.md');

    expect(result.text).toContain('Give every component a name of two words.');
  });

  // A document looks for an element of that name before its own methods. With the
  // name "parentNode" Readability would never return, these make it fail at once.
  it.each(['createElement', 'documentElement', 'querySelector', 'querySelectorAll'])(
    'reads a page with elements called "%s"',
    async (name) => {
      const elements = `<form name="${name}"></form><img name="${name}" src="/pixel.png">
        <iframe name="${name}"></iframe><embed name="${name}"><object id="${name}"></object>`;
      mockFetchResponse(`<html><body>${elements}<template>${elements}</template>
        <article><p>Boats leave at dawn.</p></article>
      </body></html>`);
      const result = await extractHtmlContent('https://example.com/harbour');

      expect(result.extractionMethod).toBe('readability');
      expect(result.text).toBe('Boats leave at dawn.');
    }
  );

  it('leaves out the notice of a banner object', async () => {
    mockFetchResponse(`<html><body>
      <object id="banner" type="application/x-shockwave-flash" data="/top.swf">
        <p>This page has a moving picture of the town, the bay, the island and the ferry. To see
          it, install the player, version 9 or later, and load the page again.</p>
        <p>Without the player you miss the slide show, the weather, the tides and the ferry
          times, but all other pages of this site work as usual.</p>
      </object>
      <div id="story">
        <p>After three years of work, the new harbour wall opened on Saturday, and the first
          boats tied up before noon. The wall is four hundred metres long, and it carries a
          footpath, a railing and two flights of steps.</p>
        <p>The harbour master, who has worked here since 1989, said the old wall let the swell
          through in every winter storm. Boats broke loose twice last year, and one of them
          sank beside the fuel dock.</p>
        <p>The town paid a third of the cost, the region paid the rest, and the fishermen gave
          their quay up for two summers. The next step is a new fuel dock, which should open
          in the spring.</p>
      </div>
    </body></html>`);
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(result.text).toMatch(/^After three years .* in the spring\.$/);
  });

  it('gives up on a page that takes too long to read', async () => {
    const depth = 400;
    const page = `<article><p>Boats leave at dawn.</p>${'<div>'.repeat(depth)}</article>`;

    await expect(extractHtmlFromString(page, 'https://example.com/deep', 100)).rejects.toThrow(
      'Reading the page took longer than 0.1 seconds'
    );
  });

  it('strips a class in the page body only when its case matches', async () => {
    // Without a doctype, a CSS class selector would match any case
    mockFetchResponse(`<html><body><div hidden>
      <div class="AD"><p>Flat to rent near the ferry.</p></div>
      <div class="wide ad"><p>Buy a boat today.</p></div>
    </div></body></html>`);
    const result = await extractHtmlContent('https://example.com/flat');

    expect(result.extractionMethod).toBe('body-fallback');
    expect(result.text).toBe('Flat to rent near the ferry.');
  });

  it('reads the page body when Readability fails', async () => {
    vi.spyOn(Readability.prototype, 'parse').mockImplementation(() => {
      throw new Error('unexpected markup');
    });
    mockFetchResponse('<html><body><article><p>Boats leave at dawn.</p></article></body></html>');
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(result.extractionMethod).toBe('body-fallback');
    expect(result.text).toBe('Boats leave at dawn.');
  });

  it('returns empty text when the whole body carries a stripped class', async () => {
    mockFetchResponse('<html><body class="sidebar"><div hidden>Links</div></body></html>');
    const result = await extractHtmlContent('https://example.com/sidebar');

    expect(result.text).toBe('');
    expect(result.wordCount).toBe(0);
  });

  it('produces markdown with heading hierarchy preserved', async () => {
    mockFetchResponse(WELL_STRUCTURED_HTML);
    const result = await extractHtmlContent('https://example.com/article');

    expect(result.markdown).toMatch(/^ ?## Section Two$/m);
    expect(result.markdown).toMatch(/^ ?### Subsection$/m);
  });

  it('produces markdown with links, bold, italic, lists preserved', async () => {
    mockFetchResponse(WELL_STRUCTURED_HTML);
    const result = await extractHtmlContent('https://example.com/article');

    expect(result.markdown).toContain('**bold text** and *italic text*');
    expect(result.markdown).toContain('[link to example](https://example.com/)');
    expect(result.markdown).toMatch(/^ ?- List item one$/m);
  });

  it('keeps every query parameter of a link in markdown', async () => {
    mockFetchResponse(
      '<html><body><article><p>See the <a href="https://example.com/search?lang=en&amp;region=eu&amp;copy=2">results</a> for details.</p></article></body></html>'
    );
    const result = await extractHtmlContent('https://example.com/links');

    expect(result.markdown).toContain(
      '[results](https://example.com/search?lang=en&region=eu&copy=2)'
    );
  });

  it('keeps the tags a text writes about in markdown', async () => {
    mockFetchResponse(
      '<html><body><article><p>Put the menu in a &lt;nav&gt; element.</p></article></body></html>'
    );
    const result = await extractHtmlContent('https://example.com/html-lesson');

    expect(result.markdown).toContain('Put the menu in a <nav> element.');
  });

  it('returns metadata (title, description, siteName, author, publishedDate)', async () => {
    mockFetchResponse(WELL_STRUCTURED_HTML);
    const result = await extractHtmlContent('https://example.com/article');

    expect(result.title).toBeTruthy();
    expect(result.siteName).toBe('Test Site');
    expect(result.publishedDate).toBe('2024-01-15T10:00:00Z');
  });

  it('extracts Open Graph metadata when available', async () => {
    mockFetchResponse(OG_ONLY_HTML);
    const result = await extractHtmlContent('https://example.com/og');

    expect(result.title).toContain('OG');
    expect(result.siteName).toBe('OG Site');
  });

  it('handles empty/minimal HTML gracefully', async () => {
    mockFetchResponse(EMPTY_HTML);
    const result = await extractHtmlContent('https://example.com/empty');

    expect(result.text).toBeDefined();
    expect(result.wordCount).toBeGreaterThanOrEqual(0);
    expect(result.sourceType).toBe('html');
  });

  it('handles fetch failures (404)', async () => {
    fetchSpy.mockResolvedValue(new Response('Not Found', { status: 404, statusText: 'Not Found' }));

    await expect(extractHtmlContent('https://example.com/missing')).rejects.toThrow('HTTP 404');
  });

  it('handles fetch failures (500)', async () => {
    fetchSpy.mockResolvedValue(
      new Response('Server Error', { status: 500, statusText: 'Internal Server Error' })
    );

    await expect(extractHtmlContent('https://example.com/error')).rejects.toThrow('HTTP 500');
  });

  it('handles fetch failures (network error)', async () => {
    fetchSpy.mockRejectedValue(new Error('Network error'));

    await expect(extractHtmlContent('https://example.com/offline')).rejects.toThrow(
      'Network error'
    );
  });

  it('handles fetch timeout', async () => {
    fetchSpy.mockRejectedValue(new DOMException('The operation was aborted', 'AbortError'));

    await expect(extractHtmlContent('https://example.com/slow')).rejects.toThrow();
  });

  it('truncates content at 50k characters', async () => {
    const longContent = `<html><body><article><p>${'a'.repeat(60000)}</p></article></body></html>`;
    mockFetchResponse(longContent);

    const result = await extractHtmlContent('https://example.com/long');
    expect(result.text.length).toBeLessThanOrEqual(50000);
    expect(result.markdown.length).toBeLessThanOrEqual(50000);
  });

  it('computes accurate wordCount', async () => {
    const html = '<html><body><article><p>One two three four five</p></article></body></html>';
    mockFetchResponse(html);

    const result = await extractHtmlContent('https://example.com/words');
    expect(result.wordCount).toBeGreaterThanOrEqual(5);
  });

  it('handles HTML entities (&amp; &lt; etc.)', async () => {
    mockFetchResponse(HTML_WITH_ENTITIES);
    const result = await extractHtmlContent('https://example.com/entities');

    expect(result.text).toContain('&');
    expect(result.text).not.toContain('&amp;');
  });

  it('handles Unicode content', async () => {
    mockFetchResponse(UNICODE_HTML);
    const result = await extractHtmlContent('https://example.com/unicode');

    expect(result.text).toContain('日本語');
    expect(result.text).toContain('Ñoño');
    expect(result.text).toContain('€');
  });

  it('extracts tables with headers, rows, and caption', async () => {
    mockFetchResponse(HTML_WITH_TABLE);
    const result = await extractHtmlContent('https://example.com/data');

    expect(result.tables).toBeDefined();
    expect(result.tables!.length).toBe(1);
    expect(result.tables![0].caption).toBe('Q1-Q4 Revenue');
    expect(result.tables![0].headers).toEqual(['Quarter', 'Revenue', 'Growth']);
    expect(result.tables![0].rows).toHaveLength(4);
    expect(result.tables![0].rows[0]).toEqual(['Q1', '$10M', '5%']);
  });

  it('extracts figures with caption, alt text, and absolute URLs', async () => {
    mockFetchResponse(HTML_WITH_FIGURES);
    const result = await extractHtmlContent('https://example.com/paper');

    expect(result.figures).toBeDefined();
    expect(result.figures!.length).toBe(2); // small icon should be filtered out
    expect(result.figures![0].url).toBe('https://example.com/images/chart1.png');
    expect(result.figures![0].caption).toBe('Figure 1: GDP growth over time');
    expect(result.figures![0].altText).toBe('GDP Growth Chart');
    expect(result.figures![0].mimeType).toBe('image/png');
    expect(result.figures![1].mimeType).toBe('image/jpeg');
  });

  it('reads the headers of a nested table from that table alone', async () => {
    mockFetchResponse(`<html><body><article><p>Trip facts</p><table><tr><td>
      <table>
        <tr><th>City</th><td>Quito</td></tr>
        <tr><th>Country</th><td>Ecuador</td></tr>
      </table>
    </td></tr></table></article></body></html>`);
    const result = await extractHtmlContent('https://example.com/nested');

    const nested = result.tables!.at(-1)!;
    expect(nested.headers).toEqual(['City']);
    expect(nested.rows).toEqual([
      ['City', 'Quito'],
      ['Country', 'Ecuador'],
    ]);
  });

  it('lists a lazy image once when noscript repeats it', async () => {
    mockFetchResponse(`<html><body><article><p>Harbour at dawn</p><figure>
      <img data-src="/harbour.webp" alt="Harbour">
      <noscript><img src="/harbour-large.webp" alt="Harbour"></noscript>
    </figure></article></body></html>`);
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(result.figures!.map((figure) => figure.url)).toEqual([
      'https://example.com/harbour.webp',
    ]);
  });

  it('takes text, tables and the date from outside noscript', async () => {
    mockFetchResponse(`<html><body>
      <noscript>
        <time datetime="2001-01-01">January 1</time>
        <table><tr><th>Browser</th></tr><tr><td>Enable scripts</td></tr></table>
      </noscript>
      <article>
        <p>Departures</p>
        <time datetime="2024-05-05">May 5</time>
        <table><tr><th>Boat</th></tr><tr><td>Dawn ferry</td></tr></table>
      </article>
    </body></html>`);
    const result = await extractHtmlContent('https://example.com/harbour');

    expect(result.publishedDate).toBe('2024-05-05');
    expect(result.tables!.map((table) => table.headers)).toEqual([['Boat']]);
    expect(result.text).not.toContain('Enable scripts');
  });

  it('does not include tables or figures fields when none found', async () => {
    mockFetchResponse(MINIMAL_HTML);
    const result = await extractHtmlContent('https://example.com/minimal');

    expect(result.tables).toBeUndefined();
    expect(result.figures).toBeUndefined();
  });
});
