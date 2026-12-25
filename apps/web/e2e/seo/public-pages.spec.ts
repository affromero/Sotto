import { expect, test } from '@playwright/test';

test('search engines get only open pages, each with its own address and preview image', async ({
  request,
  baseURL,
}) => {
  const open = async (path: string) => {
    const response = await request.get(path, {
      maxRedirects: 0,
      headers: { 'user-agent': 'Googlebot/2.1' },
    });
    expect(response.status(), path).toBe(200);
    return response;
  };

  expect(await (await open('/robots.txt')).text()).toContain(`Sitemap: ${baseURL}/sitemap.xml`);
  const sitemap = await (await open('/sitemap.xml')).text();
  const addresses = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, address]) => address);
  expect(addresses).toEqual(
    ['/about', '/terms', '/privacy', '/support'].map((path) => `${baseURL}${path}`)
  );

  for (const address of addresses) {
    const [head] = (await (await open(address)).text()).split('</head>');
    expect(head).toContain(`<link rel="canonical" href="${address}"/>`);
    expect(head).toContain(`<meta property="og:url" content="${address}"/>`);
    const preview = head.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
    expect((await open(preview ?? '')).headers()['content-type']).toBe('image/png');
  }
});
