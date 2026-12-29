import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractContent, extractFromPdfBuffer } from '@/lib/extractors';
import * as pinchtabModule from '@/lib/extractors/pinchtab';
import { logger } from '@/lib/logger';
import { WELL_STRUCTURED_HTML } from './extractors/fixtures';

// Mock the transcript client to avoid real network calls from YouTube extraction.
vi.mock('youtube-transcript-ts', () => ({
  YouTubeTranscriptApi: class {
    fetchTranscript() {
      return Promise.resolve({
        transcript: {
          snippets: [],
          videoId: 'test',
          language: 'English',
          languageCode: 'en',
          isGenerated: false,
        },
        metadata: {
          id: 'test',
          title: '',
          description: '',
          author: '',
          channelId: '',
          lengthSeconds: 0,
          viewCount: 0,
          isPrivate: false,
          isLiveContent: false,
        },
      });
    }
  },
}));

// Mock logger to avoid noise
vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// Mock Markit extractor to avoid real file parsing in facade tests
const mockExtractViaMarkit = vi.fn();
vi.mock('@/lib/extractors/markit', () => ({
  extractViaMarkit: (...args: unknown[]) => mockExtractViaMarkit(...args),
}));

describe('extractors', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function mockFetchResponse(html: string, status = 200) {
    fetchSpy.mockResolvedValue(
      new Response(html, {
        status,
        statusText: status === 200 ? 'OK' : 'Error',
        headers: { 'Content-Type': 'text/html' },
      })
    );
  }

  describe('pdf extractor', () => {
    it('extracts text from PDF buffer and returns ExtractedContent', async () => {
      vi.doMock('pdf-parse', () => ({
        PDFParse: class {
          async getText() {
            return { text: 'PDF content text here.', pages: [], total: 3 };
          }
          async getInfo() {
            return {
              total: 3,
              info: {
                Title: 'PDF Title',
                Author: 'PDF Author',
                CreationDate: new Date('2024-06-01'),
              },
            };
          }
        },
      }));

      const { extractPdfContent } = await import('@/lib/extractors/pdf');
      const buffer = Buffer.from('fake-pdf');
      const result = await extractPdfContent(buffer);

      expect(result.text).toBe('PDF content text here.');
      expect(result.sourceType).toBe('pdf');
      expect(result.extractionMethod).toBe('pdf-parse');
      expect(result.title).toBe('PDF Title');
      expect(result.author).toBe('PDF Author');
    });

    it('truncates at 50k characters', async () => {
      vi.doMock('pdf-parse', () => ({
        PDFParse: class {
          async getText() {
            return { text: 'x'.repeat(60000), pages: [], total: 1 };
          }
          async getInfo() {
            return { total: 1, info: {} };
          }
        },
      }));

      const { extractPdfContent } = await import('@/lib/extractors/pdf');
      const buffer = Buffer.from('fake-pdf');
      const result = await extractPdfContent(buffer);

      expect(result.text.length).toBeLessThanOrEqual(50000);
    });
  });

  describe('extractContent facade', () => {
    it('routes standard URLs to html extractor', async () => {
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://selfhost.example.com');
      mockFetchResponse(WELL_STRUCTURED_HTML);
      const result = await extractContent('https://example.com/article');

      expect(result.sourceType).toBe('html');
      expect(result.text).toContain('first paragraph');
      expect(fetchSpy.mock.calls[0][1]).toMatchObject({
        headers: expect.objectContaining({
          'User-Agent': 'Mozilla/5.0 (compatible; SottoBot/1.0; +https://selfhost.example.com)',
        }),
      });
    });

    it('routes YouTube URLs to youtube extractor', async () => {
      // YouTube extractor returns sourceType 'youtube' even on failure
      const result = await extractContent('https://www.youtube.com/watch?v=test123');

      expect(result.sourceType).toBe('youtube');
      expect(result.extractionMethod).toBe('youtube-transcript');
    });

    it('routes PDF URLs (by Content-Type) to Markit extractor', async () => {
      mockExtractViaMarkit.mockResolvedValue({
        text: 'PDF extracted text from URL.',
        markdown: '# PDF\n\nPDF extracted text from URL.',
        title: 'URL PDF',
        description: null,
        siteName: null,
        author: null,
        publishedDate: null,
        wordCount: 5,
        sourceType: 'pdf',
        extractionMethod: 'markit',
      });

      fetchSpy.mockResolvedValue(
        new Response(Buffer.from('fake-pdf-content'), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        })
      );

      const result = await extractContent('https://example.com/paper.pdf');

      expect(result.sourceType).toBe('pdf');
      expect(result.extractionMethod).toBe('markit');
      expect(result.text).toContain('PDF extracted text');
      expect(mockExtractViaMarkit).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ extension: '.pdf' })
      );
    });

    it('falls back to pdf-parse when Markit fails for PDF', async () => {
      mockExtractViaMarkit.mockRejectedValue(new Error('Markit PDF error'));

      vi.doMock('pdf-parse', () => ({
        PDFParse: class {
          async getText() {
            return { text: 'Fallback PDF text.', pages: [], total: 1 };
          }
          async getInfo() {
            return { total: 1, info: { Title: 'Fallback PDF' } };
          }
        },
      }));
      vi.doMock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
        getDocument: () => ({ promise: Promise.resolve({ numPages: 0 }) }),
      }));

      fetchSpy.mockResolvedValue(
        new Response(Buffer.from('fake-pdf'), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        })
      );

      const result = await extractContent('https://example.com/paper.pdf');

      expect(result.sourceType).toBe('pdf');
      expect(result.extractionMethod).toBe('pdf-parse');
    });

    it.each(['application/octet-stream', 'binary/octet-stream'])(
      'detects PDF by URL extension when Content-Type is %s',
      async (contentType) => {
        mockExtractViaMarkit.mockResolvedValue({
          text: 'Octet-stream PDF text.',
          markdown: 'Octet-stream PDF text.',
          title: null,
          description: null,
          siteName: null,
          author: null,
          publishedDate: null,
          wordCount: 3,
          sourceType: 'pdf',
          extractionMethod: 'markit',
        });

        fetchSpy.mockResolvedValue(
          new Response(Buffer.from('fake-pdf'), {
            status: 200,
            headers: { 'Content-Type': contentType },
          })
        );

        const result = await extractContent('https://example.com/download/report.pdf');

        expect(result.sourceType).toBe('pdf');
      }
    );

    it('falls back to HTML when Content-Type is missing', async () => {
      fetchSpy.mockResolvedValue(
        new Response(WELL_STRUCTURED_HTML, {
          status: 200,
          headers: {},
        })
      );

      const result = await extractContent('https://example.com/article');

      expect(result.sourceType).toBe('html');
      expect(result.text).toContain('first paragraph');
    });

    describe('Markdown and plain text files', () => {
      const README = '<p align="center"><img src="a.svg"></p>\n\n# Tool\n\nReturns `List<String>`.';

      function mockFile(body: BodyInit, contentType?: string) {
        const response = new Response(body);
        response.headers.delete('Content-Type');
        if (contentType) response.headers.set('Content-Type', contentType);
        fetchSpy.mockResolvedValue(response);
      }

      it.each([
        'text/plain; charset=utf-8',
        'text/markdown',
        'Text/Markdown; charset=UTF-8',
        'text/x-markdown; charset=utf-8',
        'text/x-rst',
      ])('keeps every word of a file served as %s', async (contentType) => {
        mockFile(README, contentType);

        const result = await extractContent('https://raw.example.com/owner/tool/main/README');

        expect(result.sourceType).toBe('text');
        expect(result.markdown).toBe(README);
        expect(result.title).toBe('Tool');
      });

      it.each([undefined, 'application/octet-stream', 'binary/octet-stream'])(
        'goes by the address when the type is %s',
        async (contentType) => {
          mockFile(README, contentType);

          const result = await extractContent('https://example.com/files/README.md?download=1');

          expect(result.markdown).toBe(README);
        }
      );

      it.each(['.markdown', '.mdx', '.txt', '.text', '.TXT'])(
        'knows the ending %s of a text file',
        async (ending) => {
          mockFile(README, 'application/octet-stream');

          const result = await extractContent(`https://example.com/files/notes${ending}`);

          expect(result.markdown).toBe(README);
        }
      );

      it('reads an unlabelled body that opens with words as text', async () => {
        mockFile('Mail bugs to <bug-tool@example.com>.');

        const result = await extractContent('https://example.com/README');

        expect(result.text).toBe('Mail bugs to <bug-tool@example.com>.');
      });

      it('decodes an old text file that is not UTF-8', async () => {
        mockFile(Buffer.from('Les Misérables', 'latin1'), 'text/plain');

        const result = await extractContent('https://example.com/17489-8.txt');

        expect(result.text).toBe('Les Misérables');
      });

      it.each(['text/plain', 'text/markdown', undefined])(
        'reads a web page served as %s like any other page',
        async (contentType) => {
          mockFetchResponse(WELL_STRUCTURED_HTML);
          const page = await extractContent('https://example.com/article');
          mockFile(WELL_STRUCTURED_HTML, contentType);

          expect(await extractContent('https://example.com/article')).toEqual(page);
        }
      );

      it.each([
        ['a page at a .md address', 'https://example.com/blob/main/README.md', 'text/html'],
        ['part of a page in an .html file', 'https://example.com/part.html', 'text/plain'],
        ['part of a page in an .htm file', 'https://example.com/part.htm', 'text/plain'],
        ['part of a page in an .xhtml file', 'https://example.com/part.xhtml', 'text/plain'],
        ['an unlabelled part of a page', 'https://example.com/part', undefined],
        ['a page with a broken type', 'https://example.com/part', 'text/html charset=utf-8'],
        [
          'a page with two types',
          'https://example.com/part',
          'text/html, text/html; charset=utf-8',
        ],
        ['a page served as text/xml', 'https://example.com/part', 'text/xml'],
      ])('reads %s as HTML', async (_name, url, contentType) => {
        mockFile('<div><p>Only the <b>words</b> count.</p></div>', contentType);

        const result = await extractContent(url);

        expect(result.sourceType).toBe('html');
        expect(result.text).toBe('Only the words count.');
      });

      it('reads an unlabelled .html file as a page when it opens with words', async () => {
        mockFile('Only the <b>words</b> count.');

        const result = await extractContent('https://example.com/part.html');

        expect(result.text).toBe('Only the words count.');
      });

      it('does not open a browser for a short file', async () => {
        vi.spyOn(pinchtabModule, 'isPinchtabAvailable').mockReturnValue(true);
        vi.spyOn(pinchtabModule, 'extractViaPinchtab').mockResolvedValue('rendered '.repeat(80));
        mockFile('Short note.', 'text/plain');

        const result = await extractContent('https://example.com/note.txt');

        expect(result.text).toBe('Short note.');
      });
    });

    it('routes DOCX URLs (by Content-Type) to Markit extractor', async () => {
      mockExtractViaMarkit.mockResolvedValue({
        text: 'Quarterly review.',
        markdown: '## Meeting Notes\n\nQuarterly review.',
        title: 'Meeting Notes',
        description: null,
        siteName: null,
        author: null,
        publishedDate: null,
        wordCount: 2,
        sourceType: 'document',
        extractionMethod: 'markit',
      });

      fetchSpy.mockResolvedValue(
        new Response(Buffer.from('fake-docx'), {
          status: 200,
          headers: {
            'Content-Type':
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          },
        })
      );

      const result = await extractContent('https://example.com/doc.docx');

      expect(result.sourceType).toBe('document');
      expect(result.extractionMethod).toBe('markit');
      expect(result.title).toBe('Meeting Notes');
      expect(mockExtractViaMarkit).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ extension: '.docx' })
      );
    });

    it('routes PPTX URLs to Markit extractor', async () => {
      mockExtractViaMarkit.mockResolvedValue({
        text: 'Slide content',
        markdown: 'Slide content',
        title: 'Deck',
        description: null,
        siteName: null,
        author: null,
        publishedDate: null,
        wordCount: 2,
        sourceType: 'document',
        extractionMethod: 'markit',
      });

      fetchSpy.mockResolvedValue(
        new Response(Buffer.from('fake-pptx'), {
          status: 200,
          headers: {
            'Content-Type':
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          },
        })
      );

      const result = await extractContent('https://example.com/deck.pptx');

      expect(result.sourceType).toBe('document');
      expect(result.extractionMethod).toBe('markit');
    });

    it('routes XLSX URLs to Markit extractor', async () => {
      mockExtractViaMarkit.mockResolvedValue({
        text: '1 2',
        markdown: '| A | B |\n|---|---|\n| 1 | 2 |',
        title: 'Data',
        description: null,
        siteName: null,
        author: null,
        publishedDate: null,
        wordCount: 2,
        sourceType: 'document',
        extractionMethod: 'markit',
      });

      fetchSpy.mockResolvedValue(
        new Response(Buffer.from('fake-xlsx'), {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          },
        })
      );

      const result = await extractContent('https://example.com/data.xlsx');

      expect(result.sourceType).toBe('document');
      expect(result.extractionMethod).toBe('markit');
    });

    it('routes EPUB URLs to Markit extractor', async () => {
      mockExtractViaMarkit.mockResolvedValue({
        text: 'Once upon a time.',
        markdown: '# Chapter 1\n\nOnce upon a time.',
        title: 'Novel',
        description: null,
        siteName: null,
        author: null,
        publishedDate: null,
        wordCount: 5,
        sourceType: 'document',
        extractionMethod: 'markit',
      });

      fetchSpy.mockResolvedValue(
        new Response(Buffer.from('fake-epub'), {
          status: 200,
          headers: { 'Content-Type': 'application/epub+zip' },
        })
      );

      const result = await extractContent('https://example.com/book.epub');

      expect(result.sourceType).toBe('document');
      expect(result.extractionMethod).toBe('markit');
    });

    it('detects document type by extension when Content-Type is octet-stream', async () => {
      mockExtractViaMarkit.mockResolvedValue({
        text: 'Report content.',
        markdown: 'Report content.',
        title: 'Report',
        description: null,
        siteName: null,
        author: null,
        publishedDate: null,
        wordCount: 2,
        sourceType: 'document',
        extractionMethod: 'markit',
      });

      fetchSpy.mockResolvedValue(
        new Response(Buffer.from('fake-docx'), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      );

      const result = await extractContent('https://example.com/report.docx');

      expect(result.sourceType).toBe('document');
      expect(result.extractionMethod).toBe('markit');
    });

    it('handles Content-Type with charset parameter', async () => {
      fetchSpy.mockResolvedValue(
        new Response(WELL_STRUCTURED_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      );

      const result = await extractContent('https://example.com/article');

      expect(result.sourceType).toBe('html');
    });
  });

  describe('extractFromPdfBuffer', () => {
    it('tries Markit first for PDF buffer extraction', async () => {
      mockExtractViaMarkit.mockResolvedValue({
        text: 'Markit PDF content.',
        markdown: '# Markit PDF\n\nMarkit PDF content.',
        title: 'Markit PDF',
        description: null,
        siteName: null,
        author: null,
        publishedDate: null,
        wordCount: 3,
        sourceType: 'pdf',
        extractionMethod: 'markit',
      });

      const result = await extractFromPdfBuffer(Buffer.from('fake-pdf'));

      expect(result.extractionMethod).toBe('markit');
      expect(result.text).toContain('Markit PDF content');
      expect(mockExtractViaMarkit).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ extension: '.pdf' })
      );
    });

    it('falls back to pdf-parse when Markit fails', async () => {
      mockExtractViaMarkit.mockRejectedValue(new Error('Markit buffer error'));

      vi.doMock('pdf-parse', () => ({
        PDFParse: class {
          async getText() {
            return { text: 'Fallback PDF buffer text.', pages: [], total: 1 };
          }
          async getInfo() {
            return { total: 1, info: { Title: 'Fallback' } };
          }
        },
      }));
      vi.doMock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
        getDocument: () => ({ promise: Promise.resolve({ numPages: 0 }) }),
      }));

      const result = await extractFromPdfBuffer(Buffer.from('fake-pdf'));

      expect(result.extractionMethod).toBe('pdf-parse');
      expect(result.sourceType).toBe('pdf');
    });
  });

  describe('Pinchtab fallback', () => {
    const THIN_HTML =
      '<html><head><meta property="og:title" content="SPA Page"><meta property="og:site_name" content="MySite"></head><body><p>Loading...</p></body></html>';
    const LONG_PINCHTAB_TEXT =
      'Key Findings\nThe research shows that browser-rendered content provides significantly richer extraction results than static HTML parsing for single-page applications and dynamic websites.\n\n- Better text extraction\n- Improved accuracy\n- More complete content';

    it('triggers Pinchtab when static extraction yields thin content', async () => {
      mockFetchResponse(THIN_HTML);
      const availableSpy = vi.spyOn(pinchtabModule, 'isPinchtabAvailable').mockReturnValue(true);
      const extractSpy = vi
        .spyOn(pinchtabModule, 'extractViaPinchtab')
        .mockResolvedValue(LONG_PINCHTAB_TEXT);

      const result = await extractContent('https://example.com/spa');

      expect(availableSpy).toHaveBeenCalled();
      expect(extractSpy).toHaveBeenCalledWith('https://example.com/spa');
      expect(result.extractionMethod).toBe('pinchtab');
      expect(result.text).toContain('research shows');
      // Preserves static OG metadata
      expect(result.title).toBe('SPA Page');
      expect(result.siteName).toBe('MySite');
      // Markdown should have formatting applied (headings, lists)
      expect(result.markdown).toContain('##');
      expect(result.markdown).toContain('- Better text extraction');
    });

    it('returns static result when Pinchtab does not improve word count', async () => {
      mockFetchResponse(THIN_HTML);
      vi.spyOn(pinchtabModule, 'isPinchtabAvailable').mockReturnValue(true);
      // Return even fewer words than static
      vi.spyOn(pinchtabModule, 'extractViaPinchtab').mockResolvedValue('Loading');

      const result = await extractContent('https://example.com/spa');

      expect(result.extractionMethod).not.toBe('pinchtab');
    });

    it('returns the static page and omits network error details', async () => {
      mockFetchResponse(THIN_HTML);
      vi.spyOn(pinchtabModule, 'isPinchtabAvailable').mockReturnValue(true);
      vi.spyOn(pinchtabModule, 'extractViaPinchtab').mockRejectedValue(
        new Error('private connection details')
      );

      const result = await extractContent('https://example.com/spa');

      expect(result.extractionMethod).not.toBe('pinchtab');
      expect(result.sourceType).toBe('html');
      expect(logger.warn).toHaveBeenCalledWith('Pinchtab fallback failed', {
        url: 'https://example.com/spa',
        error: 'Browser request failed',
      });
    });

    it.each([
      [200, 'Invalid browser response'],
      [503, 'Pinchtab /text failed: HTTP 503'],
    ] as const)('keeps browser response details out of logs for HTTP %s', async (status, error) => {
      vi.stubEnv('PINCHTAB_URL', 'http://localhost:9867');
      vi.mocked(logger.warn).mockClear();
      const url = 'https://example.com/spa';
      fetchSpy
        .mockResolvedValueOnce(
          new Response(THIN_HTML, { headers: { 'Content-Type': 'text/html' } })
        )
        .mockResolvedValueOnce(Response.json({ tabId: 'failed' }))
        .mockResolvedValueOnce(new Response('private response details', { status }))
        .mockResolvedValueOnce(Response.json({ closed: true }));

      const result = await extractContent(url);

      expect(result.text.trim()).toBe('Loading...');
      expect(logger.warn).toHaveBeenCalledWith('Pinchtab fallback failed', { url, error });
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('private');
      expect(JSON.parse(String(fetchSpy.mock.calls.at(-1)?.[1]?.body))).toEqual({
        action: 'close',
        tabId: 'failed',
      });
    });

    it('opens the validated destination in the browser without replaying the redirect chain', async () => {
      vi.stubEnv('PINCHTAB_URL', 'http://localhost:9867');
      const start = 'https://example.com/start';
      const destination = 'https://reader.example.org/pages/topic#/lesson';
      const opened: string[] = [];
      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === start) return Response.redirect('https://reader.example.org/pages/index');
        if (url === 'https://reader.example.org/pages/index') {
          return new Response(null, { status: 302, headers: { location: 'topic#/lesson' } });
        }
        if (url === destination)
          return new Response(THIN_HTML, { headers: { 'Content-Type': 'text/html' } });
        switch (new URL(url).pathname) {
          case '/navigate':
            opened.push(JSON.parse(String(init?.body)).url);
            return Response.json({ tabId: 'rendered' });
          case '/text':
            return Response.json({ url: destination, text: LONG_PINCHTAB_TEXT });
          case '/tab':
            return Response.json({ closed: true });
          default:
            throw new Error('Unexpected URL');
        }
      });
      const result = await extractContent(start);
      expect(result.extractionMethod).toBe('pinchtab');
      expect(opened).toEqual([destination]);
      expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(destination);
    });

    it('keeps the static page when the browser ended on a private address', async () => {
      vi.stubEnv('PINCHTAB_URL', 'http://localhost:9867');
      const requested: string[] = [];
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input));
        requested.push(pathname);
        if (pathname === '/navigate') return Response.json({ tabId: 'moved' });
        if (pathname === '/tab') return Response.json({ closed: true });
        if (pathname === '/text')
          return Response.json({ url: 'http://192.168.1.20/', text: 'internal '.repeat(80) });
        return new Response(THIN_HTML, { headers: { 'Content-Type': 'text/html' } });
      });

      const result = await extractContent('https://example.com/spa');

      expect(requested).toContain('/text');
      expect(logger.warn).toHaveBeenCalledWith('Pinchtab fallback failed', {
        url: 'https://example.com/spa',
        error: 'URL validation failed',
      });
      expect(result.title).toBe('SPA Page');
      expect(result.text.trim()).toBe('Loading...');
      expect(result.extractionMethod).not.toBe('pinchtab');
    });

    it('skips Pinchtab when not configured', async () => {
      mockFetchResponse(THIN_HTML);
      vi.spyOn(pinchtabModule, 'isPinchtabAvailable').mockReturnValue(false);
      const extractSpy = vi.spyOn(pinchtabModule, 'extractViaPinchtab');

      const result = await extractContent('https://example.com/spa');

      expect(extractSpy).not.toHaveBeenCalled();
      expect(result.extractionMethod).not.toBe('pinchtab');
    });

    it('does not trigger Pinchtab when static extraction has enough content', async () => {
      mockFetchResponse(WELL_STRUCTURED_HTML);
      const extractSpy = vi.spyOn(pinchtabModule, 'extractViaPinchtab');

      const result = await extractContent('https://example.com/article');

      expect(extractSpy).not.toHaveBeenCalled();
      expect(result.extractionMethod).not.toBe('pinchtab');
    });

    it('never triggers Pinchtab for YouTube URLs', async () => {
      const extractSpy = vi.spyOn(pinchtabModule, 'extractViaPinchtab');

      await extractContent('https://www.youtube.com/watch?v=test123');

      expect(extractSpy).not.toHaveBeenCalled();
    });
  });
});
