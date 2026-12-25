import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import { logger } from '../logger';
import { safeFetch } from '../url-validator';
import { getAppBaseUrl } from '../urls';
import { runWithin } from './time-limit';
import type { ExtractedContent, ExtractedTable, ExtractedFigure } from './types';

export const MAX_CONTENT_LENGTH = 50000;
const FETCH_TIMEOUT_MS = 15000;
/** A queue gives a job to another worker after 30 seconds without a sign of life. */
const READ_TIMEOUT_MS = 15000;

const STRIP_SELECTORS = [
  'script',
  'style',
  'nav',
  'footer',
  'header',
  'aside',
  'noframes',
  'iframe',
  'svg',
  'form',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  // On a page without a doctype, `.ad` would match "AD" too
  '[class~="sidebar"]',
  '[class~="nav"]',
  '[class~="footer"]',
  '[class~="header"]',
  '[class~="advertisement"]',
  '[class~="ad"]',
  '[class~="cookie-banner"]',
  '[class~="popup"]',
].join(', ');

/**
 * Browsers that run scripts read `<noscript>` as text. Parsers always read
 * `<noframes>` that way, so under that name a tag left open inside it cannot
 * swallow the rest of the page.
 */
const NOSCRIPT_TAG = /<(\/?)noscript(?=[\s/>])/gi;

/** Elements whose name becomes a property of the document they are in. */
const NAMED_ELEMENTS = 'embed, form, iframe, img, object';

/**
 * Extract content from an HTML page using Readability, or the whole page body
 * when Readability finds no article.
 */
export async function extractHtmlContent(url: string): Promise<ExtractedContent> {
  const html = await fetchHtml(url);
  return extractHtmlFromString(html, url);
}

/**
 * Extract content from a pre-fetched HTML string.
 * Use this when the HTML has already been fetched (e.g., by the MIME-routing layer).
 */
export async function extractHtmlFromString(
  html: string,
  url: string,
  limitMs = READ_TIMEOUT_MS
): Promise<ExtractedContent> {
  return runWithin(limitMs, () => readPage(html, url));
}

function readPage(html: string, url: string): ExtractedContent {
  const parse = createParser(url);
  const page = parse(html.replace(NOSCRIPT_TAG, '<$1noframes'));
  unwrapTemplates(page);
  const ogMeta = extractOpenGraphMeta(page);

  // Extract structured data from the full HTML (before Readability strips it)
  const tables = extractTables(page);
  const figures = extractFigures(page, url);

  // Try Readability first
  const readabilityResult = tryReadability(parse, html);
  if (readabilityResult && readabilityResult.content) {
    const markdown = htmlToMarkdown(readabilityResult.content);
    const text = stripHtml(readabilityResult.content);
    const truncatedText = text.substring(0, MAX_CONTENT_LENGTH);
    const truncatedMarkdown = markdown.substring(0, MAX_CONTENT_LENGTH);

    return {
      text: truncatedText,
      markdown: truncatedMarkdown,
      title: readabilityResult.title ?? ogMeta.title,
      description: readabilityResult.excerpt ?? ogMeta.description,
      siteName: readabilityResult.siteName ?? ogMeta.siteName,
      author: readabilityResult.byline ?? ogMeta.author,
      publishedDate: ogMeta.publishedDate,
      wordCount: countWords(truncatedText),
      sourceType: 'html',
      extractionMethod: 'readability',
      ...(tables.length > 0 && { tables }),
      ...(figures.length > 0 && { figures }),
    };
  }

  // Fallback to the page body
  logger.info('Readability returned null, falling back to the page body', { url });
  page.querySelectorAll(STRIP_SELECTORS).forEach((element) => element.remove());

  const bodyHtml =
    page.querySelector('article')?.innerHTML ||
    page.querySelector('main')?.innerHTML ||
    page.querySelector('body')?.innerHTML ||
    '';
  const markdown = htmlToMarkdown(bodyHtml);
  const text = stripHtml(bodyHtml);
  const truncatedText = text.substring(0, MAX_CONTENT_LENGTH);
  const truncatedMarkdown = markdown.substring(0, MAX_CONTENT_LENGTH);

  return {
    text: truncatedText,
    markdown: truncatedMarkdown,
    title: textOf(page, 'title') || ogMeta.title,
    description: attributeOf(page, 'meta[name="description"]', 'content') ?? ogMeta.description,
    siteName: ogMeta.siteName,
    author: attributeOf(page, 'meta[name="author"]', 'content') ?? ogMeta.author,
    publishedDate: ogMeta.publishedDate,
    wordCount: countWords(truncatedText),
    sourceType: 'html',
    extractionMethod: 'body-fallback',
    ...(tables.length > 0 && { tables }),
    ...(figures.length > 0 && { figures }),
  };
}

async function fetchHtml(url: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await safeFetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': `Mozilla/5.0 (compatible; SottoBot/1.0; +${getAppBaseUrl()})`,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

/** Without a window of its own, a page takes no memory for its frames and stylesheets. */
function createParser(url: string): (html: string) => Document {
  const { DOMParser, Document } = new JSDOM('', { url }).window;
  const parser = new DOMParser();

  return (html) => {
    const document = parser.parseFromString(html, 'text/html');
    // A name can hide the method of the document itself
    removeNames(Document.prototype.querySelectorAll.call(document, NAMED_ELEMENTS));
    return document;
  };
}

/**
 * Names come before the properties a document has of its own. With a form called
 * "parentNode" on the page, Readability would climb the tree without an end.
 */
function removeNames(elements: Iterable<Element>): void {
  for (const element of elements) {
    element.removeAttribute('name');
    // The id of an object counts as well. Readability needs it to know a banner,
    // so it stays, with a space that no property ends in.
    if (element.localName === 'object' && element.id) element.id += ' ';
  }
}

/**
 * Put the content of each template in its place. Components rendered on the server
 * keep text, tables and figures in templates.
 */
function unwrapTemplates(root: ParentNode): void {
  // From the outside in, so that nothing moves twice. The list grows on the way.
  const templates = Array.from(root.querySelectorAll('template'));
  for (const template of templates) {
    const { content } = template;
    // Only HTML templates have content, one inside an SVG is an ordinary element
    if (!content) continue;

    // Elsewhere the tags may be words, as in a Markdown file about `<template>` and `<style>`
    if (template.matches('[shadowrootmode], [shadowroot]')) {
      content.querySelectorAll('style, script').forEach((element) => element.remove());
    }
    removeNames(content.querySelectorAll(NAMED_ELEMENTS));
    // Once in the page, every slot would make jsdom search all of it when it is removed
    for (const slot of content.querySelectorAll('slot')) {
      while (slot.firstChild) slot.before(slot.firstChild);
      slot.remove();
    }
    content.querySelectorAll('template').forEach((inner) => templates.push(inner));
    // The spaces keep the words inside apart from those around it
    template.replaceWith(' ', content, ' ');
  }
}

/**
 * Parse the page again for Readability, which edits its document and needs the
 * images inside `<noscript>`. Templates open only in the article it picks. Open
 * from the start, a text component such as `<p><slot></slot></p>` would leave an
 * empty paragraph next to its text, and Readability would pass over the story.
 */
function tryReadability(parse: (html: string) => Document, html: string) {
  const serializer = (node: Node) => {
    const article = node as Element;
    unwrapTemplates(article);
    return article.innerHTML;
  };

  try {
    return new Readability(parse(html), { serializer }).parse();
  } catch (err) {
    logger.warn('Readability parse failed', { error: (err as Error).message });
    return null;
  }
}

interface OgMeta {
  title: string | null;
  description: string | null;
  siteName: string | null;
  author: string | null;
  publishedDate: string | null;
}

/** Trimmed attribute of the first match, or null when it is missing or blank. */
function attributeOf(root: ParentNode, selector: string, name: string): string | null {
  return root.querySelector(selector)?.getAttribute(name)?.trim() || null;
}

/** Trimmed text of each match. */
function textsOf(root: ParentNode, selector: string): string[] {
  return Array.from(root.querySelectorAll(selector), (element) => element.textContent.trim());
}

/** Text of all matches together, trimmed. */
function textOf(root: ParentNode, selector: string): string {
  return Array.from(root.querySelectorAll(selector), (element) => element.textContent)
    .join('')
    .trim();
}

function extractOpenGraphMeta(document: Document): OgMeta {
  return {
    title: attributeOf(document, 'meta[property="og:title"]', 'content'),
    description: attributeOf(document, 'meta[property="og:description"]', 'content'),
    siteName: attributeOf(document, 'meta[property="og:site_name"]', 'content'),
    author:
      attributeOf(document, 'meta[property="article:author"]', 'content') ??
      attributeOf(document, 'meta[name="author"]', 'content'),
    publishedDate:
      attributeOf(document, 'meta[property="article:published_time"]', 'content') ??
      attributeOf(document, 'meta[name="date"]', 'content') ??
      attributeOf(document, 'time[datetime]', 'datetime'),
  };
}

/**
 * Convert HTML to simple Markdown via a DOM walk.
 * Handles headings, links, bold, italic, lists, paragraphs.
 */
function htmlToMarkdown(html: string): string {
  const fragment = JSDOM.fragment(html);
  const replaceEach = (selector: string, toMarkdown: (text: string) => string) => {
    for (const element of fragment.querySelectorAll(selector)) {
      element.replaceWith(toMarkdown(element.textContent.trim()));
    }
  };

  // Replace elements with markdown equivalents
  replaceEach('h1', (text) => `\n# ${text}\n`);
  replaceEach('h2', (text) => `\n## ${text}\n`);
  replaceEach('h3', (text) => `\n### ${text}\n`);
  replaceEach('h4, h5, h6', (text) => `\n#### ${text}\n`);

  for (const link of fragment.querySelectorAll('a')) {
    const href = link.getAttribute('href');
    const text = link.textContent.trim();
    if (href && text) {
      link.replaceWith(`[${text}](${href})`);
    }
  }

  replaceEach('strong, b', (text) => `**${text}**`);
  replaceEach('em, i', (text) => `*${text}*`);
  replaceEach('li', (text) => `- ${text}\n`);
  replaceEach('br', () => '\n');
  replaceEach('p', (text) => `\n${text}\n`);
  replaceEach('blockquote', (text) => {
    const quote = text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    return `\n${quote}\n`;
  });

  // Get text and clean up
  return (fragment.textContent ?? '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => w.length > 0).length;
}

const MAX_TABLES = 10;
const MAX_ROWS_PER_TABLE = 50;
const MAX_FIGURES = 20;
const MIN_FIGURE_DIMENSION = 200;

function extractTables(document: Document): ExtractedTable[] {
  const tables: ExtractedTable[] = [];

  for (const table of document.querySelectorAll('table')) {
    if (tables.length >= MAX_TABLES) break;

    const caption = textOf(table, 'caption') || null;

    // :scope keeps the outer table's rows out of the match when tables are nested
    const headers = textsOf(table, ':scope thead th, :scope thead td, :scope tr:first-child th');

    const rows: string[][] = [];
    const rowSelector = headers.length > 0 ? ':scope tbody tr' : 'tr';
    for (const row of table.querySelectorAll(rowSelector)) {
      if (rows.length >= MAX_ROWS_PER_TABLE) break;
      const cells = textsOf(row, 'td, th');
      if (cells.some((cell) => cell.length > 0)) {
        rows.push(cells);
      }
    }

    // Skip trivial tables (layout tables with 1 row/col, or empty)
    if (rows.length === 0 || (headers.length === 0 && rows.length < 2)) continue;

    tables.push({ caption, headers, rows, sourceLabel: null });
  }

  return tables;
}

function extractFigures(document: Document, baseUrl: string): ExtractedFigure[] {
  const figures: ExtractedFigure[] = [];
  const seenUrls = new Set<string>();

  // Extract <figure> elements first (higher quality — typically editorial images)
  for (const image of document.querySelectorAll(
    'figure img, article img, main img, .post-content img, .entry-content img'
  )) {
    if (figures.length >= MAX_FIGURES) break;

    const src = image.getAttribute('src') || image.getAttribute('data-src');
    if (!src) continue;

    // Filter out tiny images (icons, tracking pixels, avatars)
    const width = parseInt(image.getAttribute('width') || '0', 10);
    const height = parseInt(image.getAttribute('height') || '0', 10);
    if (
      (width > 0 && width < MIN_FIGURE_DIMENSION) ||
      (height > 0 && height < MIN_FIGURE_DIMENSION)
    )
      continue;

    // Filter out common non-content images by URL pattern
    if (/\b(icon|logo|avatar|badge|sprite|tracking|pixel|ad[_-])\b/i.test(src)) continue;

    let absoluteUrl: string;
    try {
      const parsed = new URL(src, baseUrl);
      // Only allow http/https URLs — prevent SSRF via file://, data:, etc.
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      absoluteUrl = parsed.href;
    } catch {
      continue;
    }

    if (seenUrls.has(absoluteUrl)) continue;
    seenUrls.add(absoluteUrl);

    const figure = image.closest('figure');
    const caption = (figure && textOf(figure, 'figcaption')) || null;
    const altText = image.getAttribute('alt')?.trim() || null;

    const ext = absoluteUrl.split('?')[0].split('.').pop()?.toLowerCase() || '';
    const mimeMap: Record<string, string> = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      svg: 'image/svg+xml',
    };
    const mimeType = mimeMap[ext] || 'image/jpeg';

    figures.push({ url: absoluteUrl, caption, altText, sourceLabel: null, mimeType });
  }

  return figures;
}
