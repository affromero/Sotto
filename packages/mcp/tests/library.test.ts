import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import packageInfo from '../package.json' with { type: 'json' };
import { SottoClient } from '../src/client.js';
import { createServer } from '../src/server.js';

test('filters episodes and pages course vocabulary through the MCP protocol', async (context) => {
  const episode = (title: string, status: string) => ({
    id: title,
    title,
    status,
    visibility: 'PRIVATE',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  const calls: URL[] = [];
  context.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    calls.push(url);
    if (url.pathname === '/api/v1/episodes')
      return Response.json([
        episode('Daily greetings', 'READY'),
        episode('Making plans', 'GENERATING_AUDIO'),
        episode('Finding your way', 'GENERATING_AUDIO'),
      ]);
    assert.equal(url.pathname, '/api/v1/courses/course%20a/vocabulary');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      state: 'due',
      search: 'hola',
      page: '2',
    });
    return Response.json({ page: 2, words: [{ word: 'hola', state: 'due' }] });
  });

  const client = new Client({ name: 'library-fixture', version: '1' });
  const server = createServer(new SottoClient('fixture', 'https://sotto.example'));
  const [requester, responder] = InMemoryTransport.createLinkedPair();
  context.after(async () => {
    await client.close();
    await server.close();
  });
  await Promise.all([client.connect(requester), server.connect(responder)]);
  assert.equal(client.getServerVersion()?.version, packageInfo.version);
  const textResponse = z.object({ content: z.array(z.object({ text: z.string() })).min(1) });
  const call = async (name: string, args: Record<string, unknown>) =>
    textResponse.parse(await client.callTool({ name, arguments: args })).content[0]!.text;

  const unfiltered = await call('list_episodes', {});
  assert.match(unfiltered, /Daily greetings/);
  assert.match(unfiltered, /Finding your way/);
  const filtered = await call('list_episodes', { status: 'GENERATING_AUDIO', limit: 1 });
  assert.match(filtered, /Making plans/);
  assert.doesNotMatch(filtered, /Daily greetings|Finding your way/);
  const vocabulary = await call('list_course_vocabulary', {
    course_id: 'course a',
    state: 'due',
    search: 'hola',
    page: 2,
  });
  assert.deepEqual(JSON.parse(vocabulary), { page: 2, words: [{ word: 'hola', state: 'due' }] });
  const invalid = await client.callTool({
    name: 'list_course_vocabulary',
    arguments: { course_id: 'course a', search: 'x'.repeat(101) },
  });
  assert.equal(invalid.isError, true);
  assert.equal(calls.length, 3);
});
