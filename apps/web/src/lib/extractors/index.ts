import { extractHtmlFromString } from './html';
import { countWords, MAX_CONTENT_LENGTH } from './html';
import { extractViaMarkit } from './markit';
import { extractPdfContent } from './pdf';
import { isPinchtabAvailable, extractViaPinchtab, pinchtabFailureReason } from './pinchtab';
import { decodeText, extractTextFromString, startsLikeWebPage } from './text';
import { textToMarkdown } from './text-to-markdown';
import { isYouTubeUrl, extractYouTubeContent } from './youtube';
import { safeFetchWithUrl } from '../url-validator';
import { logger } from '../logger';
import { getAppBaseUrl } from '../urls';
import type { ExtractedContent } from './types';
export type { ExtractedContent } from './types';

const MIN_WORD_COUNT = 50;
const FETCH_TIMEOUT_MS = 15000;

/** MIME types that indicate HTML content. Feeds are read with the same parser. */
const HTML_MIME_TYPES = new Set(['text/html', 'application/xhtml+xml', 'text/xml']);

/** What file stores send when they do not know the type. S3 uses the second one. */
const GENERIC_MIME_TYPES = new Set(['application/octet-stream', 'binary/octet-stream']);

/** MIME types for document formats handled by Markit (Phase 2) */
const DOCUMENT_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/epub+zip',
]);

/** Extension-to-type mapping for when Content-Type is generic */
const EXTENSION_MAP: Record<string, 'html' | 'pdf' | 'document' | 'text'> = {
  '.html': 'html',
  '.htm': 'html',
  '.xhtml': 'html',
  '.pdf': 'pdf',
  '.docx': 'document',
  '.pptx': 'document',
  '.xlsx': 'document',
  '.epub': 'document',
  '.md': 'text',
  '.markdown': 'text',
  '.mdx': 'text',
  '.txt': 'text',
  '.text': 'text',
};

/**
 * Parse the MIME type from a Content-Type header, stripping charset and params.
 * Some servers forget the semicolon or send the header twice.
 */
function parseMimeType(contentType: string | null): string | null {
  const [mimeType] = (contentType ?? '')
    .trim()
    .toLowerCase()
    .split(/[\s;,]/);
  return mimeType || null;
}

/**
 * Extract the file extension from a URL path (e.g., '.pdf' from 'https://example.com/paper.pdf').
 */
function getUrlExtension(url: string): string | null {
  try {
    const pathname = new URL(url).pathname;
    const lastDot = pathname.lastIndexOf('.');
    if (lastDot === -1) return null;
    return pathname.substring(lastDot).toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Detect the content category from MIME type and URL extension.
 * Returns 'html' | 'pdf' | 'document' | 'text' | null.
 */
function detectContentType(
  mimeType: string | null,
  url: string
): 'html' | 'pdf' | 'document' | 'text' | null {
  const byExtension = EXTENSION_MAP[getUrlExtension(url) ?? ''] ?? null;

  if (mimeType) {
    if (HTML_MIME_TYPES.has(mimeType)) return 'html';
    if (mimeType === 'application/pdf') return 'pdf';
    if (DOCUMENT_MIME_TYPES.has(mimeType)) return 'document';
    // Raw file hosts serve parts of web pages as plain text too
    if (mimeType.startsWith('text/')) return byExtension === 'html' ? 'html' : 'text';
  }

  // For generic/missing MIME types, fall back to URL extension
  return !mimeType || GENERIC_MIME_TYPES.has(mimeType) ? byExtension : null;
}

/**
 * Extract content from a URL, routing to the appropriate extractor.
 *
 * Routing order:
 * 1. YouTube → dedicated transcript extractor
 * 2. Fetch URL, inspect Content-Type
 * 3. PDF → pdf-parse extractor (Markit in Phase 2)
 * 4. Document (DOCX/PPTX/XLSX/EPUB) → error until Markit (Phase 2)
 * 5. Markdown and plain text → kept as written
 * 6. HTML (default) → Readability or page body, with Pinchtab fallback for thin content
 */
export async function extractContent(url: string): Promise<ExtractedContent> {
  logger.info('Extracting content', { url });

  if (isYouTubeUrl(url)) {
    return extractYouTubeContent(url);
  }

  // Fetch with generic Accept header — critical for content negotiation
  // so servers return PDF/DOCX instead of HTML wrapper pages
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let response: Response;
  let renderUrl: string;
  try {
    const fetched = await safeFetchWithUrl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': `Mozilla/5.0 (compatible; SottoBot/1.0; +${getAppBaseUrl()})`,
        Accept: '*/*',
        'Accept-Language': 'en-US,en;q=0.5',
      },
    });

    response = fetched.response;
    renderUrl = fetched.url;
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
  } finally {
    clearTimeout(timeout);
  }

  const mimeType = parseMimeType(response.headers.get('content-type'));
  const contentCategory = detectContentType(mimeType, url);

  logger.info('Content-Type detected', { url, mimeType, contentCategory });

  // Route by detected content type
  if (contentCategory === 'pdf') {
    const buffer = Buffer.from(await response.arrayBuffer());
    const extension = getUrlExtension(url) || '.pdf';
    try {
      return await extractViaMarkit(buffer, { extension, url });
    } catch (err) {
      logger.warn('Markit PDF extraction failed, falling back to pdf-parse', {
        url,
        error: (err as Error).message,
      });
      return extractPdfContent(buffer);
    }
  }

  if (contentCategory === 'document') {
    const buffer = Buffer.from(await response.arrayBuffer());
    const extension = getUrlExtension(url) || '.bin';
    return extractViaMarkit(buffer, { extension, url });
  }

  const body = await response.arrayBuffer();
  const html = new TextDecoder().decode(body);

  // A page labelled as text is still a page. Without a label, only a body that opens with words is text.
  const isText =
    contentCategory === 'text'
      ? !startsLikeWebPage(html)
      : !contentCategory && !mimeType && /^\s*[^\s<]/.test(html);
  if (isText) {
    return extractTextFromString(decodeText(body, response.headers.get('content-type')));
  }

  // Default: treat as HTML
  const htmlResult = await extractHtmlFromString(html, url);

  if (htmlResult.wordCount >= MIN_WORD_COUNT) {
    return htmlResult;
  }

  // Pinchtab fallback for thin HTML content (JS-heavy SPAs)
  if (!isPinchtabAvailable()) {
    logger.info('Thin extraction, Pinchtab not configured', {
      url,
      wordCount: htmlResult.wordCount,
    });
    return htmlResult;
  }

  try {
    logger.info('Thin extraction, trying Pinchtab fallback', {
      url,
      wordCount: htmlResult.wordCount,
    });
    const pinchtabText = await extractViaPinchtab(renderUrl);
    const pinchtabWordCount = countWords(pinchtabText);

    if (pinchtabWordCount > htmlResult.wordCount) {
      logger.info('Pinchtab produced richer content', {
        url,
        staticWords: htmlResult.wordCount,
        pinchtabWords: pinchtabWordCount,
      });
      const truncated = pinchtabText.substring(0, MAX_CONTENT_LENGTH);
      const markdown = textToMarkdown(truncated);
      return {
        text: truncated,
        markdown: markdown || truncated,
        title: htmlResult.title,
        description: htmlResult.description,
        siteName: htmlResult.siteName,
        author: htmlResult.author,
        publishedDate: htmlResult.publishedDate,
        wordCount: pinchtabWordCount,
        sourceType: 'html',
        extractionMethod: 'pinchtab',
        ...(htmlResult.tables && { tables: htmlResult.tables }),
        ...(htmlResult.figures && { figures: htmlResult.figures }),
        ...(htmlResult.keyStatistics && { keyStatistics: htmlResult.keyStatistics }),
      };
    }

    logger.info('Pinchtab did not improve extraction', { url });
    return htmlResult;
  } catch (err) {
    logger.warn('Pinchtab fallback failed', { url, error: pinchtabFailureReason(err) });
    return htmlResult;
  }
}

/**
 * Extract content from a PDF buffer.
 * Tries Markit first (better markdown), falls back to pdf-parse.
 */
export async function extractFromPdfBuffer(buffer: Buffer): Promise<ExtractedContent> {
  try {
    return await extractViaMarkit(buffer, { extension: '.pdf', url: 'buffer://pdf' });
  } catch (err) {
    logger.warn('Markit PDF buffer extraction failed, falling back to pdf-parse', {
      error: (err as Error).message,
    });
    return extractPdfContent(buffer);
  }
}
