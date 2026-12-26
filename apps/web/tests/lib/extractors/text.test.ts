import { describe, expect, it } from 'vitest';
import {
  decodeText,
  extractTextFromString,
  readableText,
  startsLikeWebPage,
} from '@/lib/extractors/text';

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

describe('extractTextFromString', () => {
  it.each([
    ['generics and type parameters', 'Use `Map<String, List<Integer>>` or Vec<T> for lookups.'],
    ['placeholders in commands', 'git clone <repository-url> && cd <folder>'],
    ['comparisons', 'Loop while a < b && c > d, then stop.'],
    [
      'HTML code samples',
      '```html\n<script setup>\nconst a = 1;\n</script>\n<template>Hi</template>\n```',
    ],
    ['nested lists', '- one\n  - two\n    - three'],
    ['tables', '| Type | Size |\n| :--- | ---: |\n| `Vec<T>` | 24 |'],
    ['reference links', 'See [the guide][1].\n\n[1]: https://example.com/guide "Guide"'],
    [
      'HTML inside Markdown',
      '<p align="center"><img src="logo.svg"></p>\n\n<details>\n<summary>More</summary>\n\nHidden words\n\n</details>',
    ],
    ['front matter', '---\ntitle: Setup\ntags: [a, b]\n---\n\nFirst step.'],
    ['short picture data', 'A dot: `data:image/gif;base64,R0lGODlhAQABAAAAACw=`.'],
  ])('keeps %s as written', (_name, source) => {
    const result = extractTextFromString(source);

    expect(result.text).toBe(source);
    expect(result.markdown).toBe(source);
  });

  it('describes the file as text', () => {
    expect(extractTextFromString('Three short words')).toMatchObject({
      title: null,
      wordCount: 3,
      sourceType: 'text',
      extractionMethod: 'plain-text',
    });
  });

  it('drops a byte order mark, NUL characters and carriage returns', () => {
    expect(extractTextFromString('\ufeff# Title\r\n\r\nOne\0 two\rthree\r\n').text).toBe(
      '# Title\n\nOne two\nthree'
    );
  });

  it('cuts a long file at the content limit without breaking a character', () => {
    const { text } = extractTextFromString(`a${'😀'.repeat(30_000)}`);

    expect(text).toHaveLength(50_000);
    expect(text.isWellFormed()).toBe(true);
  });

  it.each([
    [
      'a picture in a tag',
      '<img src="data:image/png;base64,%"> The story.',
      '<img src="data:image"> The story.',
    ],
    [
      'a picture in Markdown',
      '![](data:image/png;base64,%) The story.',
      '![](data:image) The story.',
    ],
    [
      'a picture at the end',
      'The story.\n\n[1]: <data:image/png;base64,%>',
      'The story.\n\n[1]: <data:image>',
    ],
  ])('leaves room for the words next to %s', (_name, source, kept) => {
    expect(extractTextFromString(source.replaceAll('%', 'iVBORw0KGg'.repeat(9_000))).text).toBe(
      kept
    );
  });

  it.each([
    '',
    ' \r\n\t\n',
    '\ufeff',
    '<p align="center"><a href="https://a.example"><img src="b.svg" alt="CI"></a></p>',
    '[![](https://a.example/b.svg)](https://b.example)',
    '<!-- Nothing here yet -->',
  ])('has no words for a file without readable text (%j)', (source) => {
    expect(extractTextFromString(source)).toMatchObject({
      text: '',
      markdown: '',
      wordCount: 0,
      title: null,
    });
  });
});

describe('readableText', () => {
  it('leaves out comments, tags and addresses', () => {
    expect(
      readableText(
        '<!-- a\nb --><img alt="c" src="d.svg">Read <https://e.example> or <b>this</b><!-- f'
      )
    ).toMatch(/^Read\s+or\s+this$/);
  });

  it('counts comparisons as text', () => {
    expect(readableText('a < b and c > d')).toBe('a < b and c > d');
  });
});

describe('title of a text file', () => {
  it.each([
    [
      'front matter',
      '---\nlayout: doc\ntitle: "Getting Started"\n---\n\n# Other',
      'Getting Started',
    ],
    ['front matter with a tag name', '---\ntitle: <Suspense>\n---\n\nText', '<Suspense>'],
    ['heading below front matter without a title', '---\nlayout: doc\n---\n\n# Setup', 'Setup'],
    ['heading below an empty title', '---\ntitle: ""\n---\n\n# Setup', 'Setup'],
    ['first main heading', '# Setup #\n\n# Later', 'Setup'],
    ['only main heading below other text', 'English | Deutsch\n\n# Setup\n\n## Later', 'Setup'],
    ['heading below badges', '[![CI](a.svg)](b)\n<br>\n\n# Setup\n\n# Later', 'Setup'],
    ['underlined heading', 'Linux kernel\n============\n\nText', 'Linux kernel'],
    [
      'HTML heading',
      '<div>\n<h1 align="center">\n  <img src="a.svg"> My <b>Tool</b>\n</h1>\n</div>',
      'My Tool',
    ],
    ['badges and links', '# [Tool](https://a.example) [![CI](b.svg)](https://b.example)', 'Tool'],
    ['code and emphasis', '# **Using** `List<String>`', 'Using List<String>'],
    ['heading anchor', '# Render Functions {#render-functions}', 'Render Functions'],
    ['entities', '# &lt;auto-complete&gt; &amp; M&uuml;nchen', '<auto-complete> & München'],
    ['heading with a mark before its badges', '# Tool &middot; [![CI](a.svg)](b)', 'Tool'],
  ])('comes from the %s', (_name, source, title) => {
    expect(extractTextFromString(source).title).toBe(title);
  });

  it('is cut when a heading runs on', () => {
    const { title } = extractTextFromString(`# ${'word '.repeat(100)}`);

    expect(title).toHaveLength(200);
  });

  it.each([
    ['a comment in a code block', '```sh\n# install\nnpm i\n```\n\nText'],
    ['a comment in an open code block', '~~~\n# install'],
    ['a hidden comment', '<!--\n# Old name\n-->\n\nText'],
    ['a lower heading', '## Install\n\nText'],
    ['a hashtag', '#language learning'],
    ['a heading with only a logo', '# ![](logo.svg)'],
    ['the first of several sections', 'A tool for lists.\n\n# Install\n\nText\n\n# Usage'],
  ])('is null for %s', (_name, source) => {
    expect(extractTextFromString(source).title).toBeNull();
  });

  it.each([
    ['open brackets', '# ', '['],
    ['image starts', '# ', '!['],
    ['open tags', '', '<h1 '],
    ['blanks', '# a', ' '],
    ['entities', '# ', '&#x41;'],
    ['open code blocks', '', '```\n'],
  ])('is found quickly in a long run of %s', (_name, start, repeated) => {
    const started = performance.now();
    extractTextFromString(start + repeated.repeat(50_000));

    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('is found quickly in front matter with a long run of blanks', () => {
    const started = performance.now();
    extractTextFromString(`---\ntitle: a${' '.repeat(49_000)}b\n---\n\nText`);

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('decodeText', () => {
  it('uses the charset of the server', () => {
    expect(decodeText(bytes(0x93, 0xfa, 0x96, 0x7b), 'text/plain; charset=Shift_JIS')).toBe('日本');
    expect(decodeText(bytes(0x6e, 0xf1, 0x61), 'text/plain; charset="iso-8859-1"')).toBe('nña');
  });

  it('reads UTF-8 when the server names no charset or an unknown one', () => {
    const body = bytes(0xc3, 0xa9, 0x74, 0xc3, 0xa9);

    expect(decodeText(body, null)).toBe('été');
    expect(decodeText(body, 'text/plain')).toBe('été');
    expect(decodeText(body, 'text/plain; charset=unknown-8bit')).toBe('été');
  });

  it.each(['text/plain', 'text/plain; charset=utf-8'])(
    'reads Latin-1 when the bytes are not UTF-8 (%s)',
    (contentType) => {
      expect(decodeText(bytes(0x4d, 0x69, 0x73, 0xe9, 0x72), contentType)).toBe('Misér');
    }
  );

  it('reads UTF-8 when the server names another charset for every file', () => {
    const body = bytes(0xc3, 0xa9, 0x74, 0xc3, 0xa9);

    expect(decodeText(body, 'text/plain; charset=iso-8859-1')).toBe('été');
    expect(decodeText(body, 'text/plain; charset=us-ascii')).toBe('été');
  });

  it('reads UTF-16 by its byte order mark or its name', () => {
    expect(decodeText(bytes(0xff, 0xfe, 0x1f, 0x04, 0x40, 0x04), 'text/plain')).toBe('Пр');
    expect(
      decodeText(bytes(0xfe, 0xff, 0x04, 0x1f, 0x04, 0x40), 'text/plain; charset=utf-16')
    ).toBe('Пр');
    expect(decodeText(bytes(0x48, 0x00, 0x69, 0x00), 'text/plain; charset=utf-16le')).toBe('Hi');
  });

  it('stays with UTF-8 when a single byte is damaged', () => {
    const body = bytes(0xc3, 0xa9, 0x74, 0xc3, 0xa9, 0x20, 0xe9);

    expect(decodeText(body, 'text/plain')).toBe('été \ufffd');
  });
});

describe('startsLikeWebPage', () => {
  it.each([
    '<!DOCTYPE html><title>x</title>',
    '\ufeff\n  <!doctype HTML PUBLIC "-//W3C//DTD HTML 4.01//EN">',
    '<!doctypehtml><html>',
    '<html lang="en">',
    '<HEAD><title>x</title></HEAD>',
    '<!-- saved copy --><!-- two -->\n<html>',
    '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml">',
    '<title>x</title><p>Text',
    '<meta charset="utf-8"><title>x</title>',
    '<link rel="stylesheet" href="a.css">',
  ])('recognizes a page: %j', (body) => {
    expect(startsLikeWebPage(body)).toBe(true);
  });

  it.each([
    '',
    '# Title',
    '<p align="center"><img src="logo.svg"></p>',
    '<h1>Tool</h1>',
    '<div align="center">',
    '<header>Tool</header>',
    '<script setup>\nconst a = 1;\n</script>\n\n# Tool',
    '<!-- badges -->\n# Tool',
    '<!-- never closed <html>',
    'Write <!DOCTYPE html> first.',
  ])('leaves a text file alone: %j', (body) => {
    expect(startsLikeWebPage(body)).toBe(false);
  });
});
