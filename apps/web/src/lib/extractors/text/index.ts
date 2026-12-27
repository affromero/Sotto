import { JSDOM } from 'jsdom';
import { countWords, MAX_CONTENT_LENGTH } from '../html';
import type { ExtractedContent } from '../types';

/** A file names itself near the top. The limit also keeps the title patterns fast on odd input. */
const TITLE_SEARCH_LENGTH = 5000;
const MAX_TITLE_LENGTH = 200;

/** A picture stored inside the file. One can be longer than all the words. */
const EMBEDDED_PICTURE = /data:image\/[^\s"'()<>]{200,}/g;

/**
 * Keep a Markdown or plain text file as its author wrote it. An HTML parser
 * would take generics, placeholders and code samples for tags and drop them.
 * A file with nothing but pictures and comments counts as empty.
 */
export function extractTextFromString(source: string): ExtractedContent {
  // PostgreSQL cannot store a NUL character
  const written = source
    .replaceAll('\0', '')
    .replace(/\r\n?/g, '\n')
    .replace(EMBEDDED_PICTURE, 'data:image')
    .trim()
    .slice(0, MAX_CONTENT_LENGTH)
    .toWellFormed();
  const text = hasWords(readableText(written)) ? written : '';
  const title = findTitle(text);

  return {
    text,
    markdown: text,
    title: title?.slice(0, MAX_TITLE_LENGTH).toWellFormed() || null,
    description: null,
    siteName: null,
    author: null,
    publishedDate: null,
    wordCount: countWords(text),
    sourceType: 'text',
    extractionMethod: 'plain-text',
  };
}

/**
 * What a reader sees of a source: no comments, tags or addresses. Only for
 * measuring, because it drops `<T>` as well.
 */
export function readableText(source: string): string {
  return source
    .replace(/<!--[\s\S]*?(?:-->|$)|<\/?[a-z][^<>]*>|https?:\/\/[^\s)>\]]+/gi, ' ')
    .trim();
}

function hasWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * Decode a text file. Its bytes say more than the charset its server names,
 * because many servers send the same one for every file. Without a useful name,
 * a file is in Latin-1 when more letters break than survive as UTF-8.
 */
export function decodeText(body: ArrayBuffer, contentType: string | null): string {
  const [first, second] = new Uint8Array(body);
  if (first === 0xff && second === 0xfe) return new TextDecoder('utf-16le').decode(body);
  if (first === 0xfe && second === 0xff) return new TextDecoder('utf-16be').decode(body);

  const text = new TextDecoder().decode(body);
  const start = text.slice(0, MAX_CONTENT_LENGTH);
  const broken = start.match(/\ufffd/g)?.length ?? 0;
  const intact = start.match(/[^\p{ASCII}\ufffd]/gu)?.length ?? 0;
  if (intact > 0 && intact >= broken) return text;

  const charset = contentType?.match(/charset=["']?([^\s;"',]+)/i)?.[1];
  try {
    const named = new TextDecoder(charset);
    if (named.encoding !== 'utf-8') return named.decode(body);
  } catch {
    // No such charset: go by the bytes
  }
  return broken > 0 ? new TextDecoder('windows-1252').decode(body) : text;
}

/**
 * Whether a body opens the way a web page does. Paragraphs, headings, images
 * and comments do not count: many README files start with them.
 */
export function startsLikeWebPage(body: string): boolean {
  let rest = body.trimStart();
  while (rest.startsWith('<!--')) {
    const end = rest.indexOf('-->');
    if (end === -1) return false;
    rest = rest.slice(end + 3).trimStart();
  }
  return /^<(?:!doctype\s*html|\?xml|html|head|body|title|meta|link)\b/i.test(rest);
}

/** The title in the front matter, or the first main heading outside code blocks and comments. */
function findTitle(text: string): string | null {
  const frontMatter = /^---\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);
  const fields = frontMatter?.[1].slice(0, TITLE_SEARCH_LENGTH) ?? '';
  const named = /^title:[ \t]*(["']?)([^\s>|"'].*?)\1[ \t]*$/m.exec(fields);
  if (named) return named[2];

  const body = text
    .slice(frontMatter?.[0].length ?? 0)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1|$(?![\s\S]))/gm, '');
  const top = body.slice(0, TITLE_SEARCH_LENGTH);
  const heading = /^ {0,3}#[ \t]+(.+)$|^(.+)\n={2,}[ \t]*$|<h1\b[^>]*>([\s\S]*?)<\/h1>/im.exec(top);
  if (!heading) return null;

  // Below other text, the first of several main headings names a section
  const rest = body.slice(heading.index + heading[0].length);
  if (hasWords(plainTitle(top.slice(0, heading.index))) && /^ {0,3}#[ \t]/m.test(rest)) return null;

  return plainTitle(heading[1] ?? heading[2] ?? heading[3]);
}

/** The words of a heading, without badges, link targets, layout tags and Markdown marks. */
function plainTitle(heading: string): string {
  return heading
    .replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, ' ')
    .replace(/\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, '$1')
    .replace(
      /<\/?(?:a|b|br|code|div|em|font|h[1-6]|i|image|img|kbd|p|picture|small|source|span|strong|sub|sup)\b[^>]*>/gi,
      ' '
    )
    .replace(/\{#[^}]*\}[ \t]*$/, '')
    .replace(/[*`]|[ \t]#+[ \t]*$/g, '')
    .replace(/&#?\w+;/g, (entity) => JSDOM.fragment(entity).textContent ?? '')
    .replace(/\s+/g, ' ')
    .replace(/ [|·•–—-] ?$/, '')
    .trim();
}
