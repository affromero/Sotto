import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isolatedFixture } from './isolated-fixture';

const executeCodex = vi.fn();
const executeClaudeCode = vi.fn();
const executeAgy = vi.fn();

vi.mock('@/lib/codex-client', () => ({
  isCodexCleanupError: () => false,
  executeCodex,
  streamCodex: async function* () {
    yield 'stream';
  },
}));
vi.mock('@/lib/claude-code-client', () => ({
  isClaudeCleanupError: () => false,
  executeClaudeCode,
  streamClaudeCode: async function* () {
    yield 'stream';
  },
}));
vi.mock('@/lib/agents/agy-client', () => ({
  isAgyCleanupError: () => false,
  executeAgy,
  streamAgy: async function* () {
    yield 'stream';
  },
}));

describe('CLI agent providers', () => {
  it('enforces a recognition output ceiling through the canonical Codex boundary', async () => {
    const { CodexProvider } = await import('@/lib/providers/codex');
    executeCodex.mockImplementationOnce(async (system, input, options) => {
      expect(system).toBe('Read the page');
      expect(input).toBe('Transcribe');
      if (options.maxOutputBytes === 512)
        throw new Error('Recognition output exceeds its byte limit.');
      return { content: 'unbounded' };
    });
    await expect(
      new CodexProvider().generateResponse(
        'Read the page',
        [{ role: 'user', content: 'Transcribe' }],
        {
          maxOutputBytes: 512,
        }
      )
    ).rejects.toThrow('Recognition output exceeds its byte limit.');
  });
  it('preserves an explicit isolation requirement at the Codex process boundary', async () => {
    const { CodexProvider } = await import('@/lib/providers/codex');
    const isolated = isolatedFixture();
    executeCodex.mockRejectedValueOnce(new Error('Isolated Codex execution is not supported'));
    await expect(
      new CodexProvider().generateResponse('', [{ role: 'user', content: 'Prepare practice' }], {
        isolated,
      })
    ).rejects.toThrow('Isolated Codex execution is not supported');
    expect(executeCodex).toHaveBeenCalledWith(
      '',
      'Prepare practice',
      expect.objectContaining({ isolated })
    );
  });
  it('keeps isolated authority rejection visible to the Claude caller', async () => {
    const { ClaudeCodeProvider } = await import('@/lib/providers/claude-code');
    const isolated = isolatedFixture();
    executeClaudeCode.mockRejectedValueOnce(new Error('broker authority revoked'));
    await expect(
      new ClaudeCodeProvider().generateResponse(
        '',
        [{ role: 'user', content: 'Prepare practice' }],
        { model: 'claude-code:claude-test-model', isolated }
      )
    ).rejects.toThrow('broker authority revoked');
    expect(executeClaudeCode).toHaveBeenCalledWith(
      '',
      'Prepare practice',
      expect.objectContaining({ isolated })
    );
  });
  beforeEach(() => {
    vi.clearAllMocks();
    executeCodex.mockResolvedValue({
      content: 'ok',
      inputTokens: 20,
      outputTokens: 7,
      model: 'codex:captured#effort=high',
    });
    executeClaudeCode.mockResolvedValue({ content: 'ok', inputTokens: 0, outputTokens: 0 });
    executeAgy.mockResolvedValue({
      content: 'ok',
      inputTokens: 0,
      outputTokens: 0,
      model: 'agy:gemini-test',
    });
  });

  it('propagates per-turn web access to Codex', async () => {
    const { CodexProvider } = await import('@/lib/providers/codex');
    const result = await new CodexProvider().generateResponse(
      '',
      [{ role: 'user', content: 'Research this' }],
      {
        model: 'codex:gpt-5.6-sol',
        useWebSearch: true,
      }
    );

    expect(executeCodex).toHaveBeenCalledWith('', 'Research this', {
      model: 'codex:gpt-5.6-sol',
      useWebSearch: true,
    });
    expect(result).toMatchObject({
      inputTokens: 20,
      outputTokens: 7,
      model: 'codex:captured#effort=high',
    });
  });

  it('preserves images and exercise text at the Codex process boundary', async () => {
    const { CodexProvider } = await import('@/lib/providers/codex');
    const image = { type: 'image_url' as const, url: 'data:image/png;base64,aGVsbG8=' };
    executeCodex.mockImplementationOnce(
      async (system: string, prompt: string, options: { images: unknown }) => ({
        content: JSON.stringify({ system, prompt, images: options.images }),
        inputTokens: 20,
        outputTokens: 7,
        model: 'codex:captured#effort=high',
      })
    );
    const result = await new CodexProvider().generateResponse('Read the marks', [
      { role: 'user', content: [image, { type: 'text', text: 'Interpret this exercise' }] },
    ]);
    expect(JSON.parse(result.content)).toEqual({
      system: 'Read the marks',
      prompt: 'Interpret this exercise',
      images: [image],
    });
  });

  it('preserves Claude image parts for the base64 stdin transport', async () => {
    const { ClaudeCodeProvider } = await import('@/lib/providers/claude-code');
    const image = { type: 'image_url' as const, url: 'data:image/png;base64,aGVsbG8=' };
    await new ClaudeCodeProvider().generateResponse('', [
      { role: 'user', content: [image, { type: 'text', text: 'Describe it' }] },
    ]);

    expect(executeClaudeCode).toHaveBeenCalledWith(
      '',
      'Describe it',
      expect.objectContaining({ images: [image] })
    );
  });

  it('forwards the schema and unwraps one complete Claude JSON fence', async () => {
    const { ClaudeCodeProvider } = await import('@/lib/providers/claude-code');
    const jsonSchema = {
      name: 'finding_wrapper',
      schema: {
        type: 'object',
        properties: { finding: { type: 'object' } },
        required: ['finding'],
      },
    };
    executeClaudeCode.mockResolvedValueOnce({
      content: '```json\n{"finding":{"ok":true}}\n```',
      inputTokens: 10,
      outputTokens: 5,
    });
    const result = await new ClaudeCodeProvider().generateResponse(
      'Grade response',
      [{ role: 'user', content: 'Answer text' }],
      { jsonSchema }
    );
    expect(executeClaudeCode).toHaveBeenCalledWith(
      'Grade response',
      'Answer text',
      expect.objectContaining({ jsonSchema })
    );
    expect(result.content).toBe('{"finding":{"ok":true}}');
  });

  it('injects jsonSchema instructions and unwraps fenced JSON in AgyProvider', async () => {
    const { AgyProvider } = await import('@/lib/providers/agents/agy');
    const jsonSchema = {
      name: 'finding_wrapper',
      schema: {
        type: 'object',
        properties: { finding: { type: 'object' } },
        required: ['finding'],
      },
    };
    executeAgy.mockResolvedValueOnce({
      content: '```json\n{"finding":{"ok":true}}\n```',
      inputTokens: 10,
      outputTokens: 5,
      model: 'agy:gemini-test',
    });
    const result = await new AgyProvider().generateResponse(
      'Grade response',
      [{ role: 'user', content: 'Answer text' }],
      { jsonSchema }
    );
    expect(executeAgy).toHaveBeenCalledWith(
      expect.stringContaining(JSON.stringify(jsonSchema.schema)),
      'Answer text',
      expect.objectContaining({ jsonSchema })
    );
    expect(result.content).toBe('{"finding":{"ok":true}}');
  });

  it.each([
    'I cannot grade this. Example: {"finding":{"ok":true}}',
    'Here is the review.\n```json\n{"items":[]}\n```',
    '{"items":[]} incomplete',
    '```json\n{"items":[]}',
    '"a string containing {braces}"',
    '[{"nested":true}]',
  ])('preserves the complete structured response for validation: %s', async (content) => {
    const { ClaudeCodeProvider } = await import('@/lib/providers/claude-code');
    const { AgyProvider } = await import('@/lib/providers/agents/agy');
    executeClaudeCode.mockResolvedValueOnce({ content });
    executeAgy.mockResolvedValueOnce({ content });
    for (const provider of [new ClaudeCodeProvider(), new AgyProvider()]) {
      const result = await provider.generateResponse(
        'Review',
        [{ role: 'user', content: 'Answer' }],
        {
          jsonSchema: { name: 'review', schema: { type: 'object' } },
        }
      );
      expect(result.content).toBe(content);
    }
  });
});
