import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockCacheGet = vi.fn();
const mockCacheSet = vi.fn();
const serverConfiguration = vi.hoisted(() => ({
  values: {} as Record<string, string | undefined>,
}));

vi.mock('@/lib/server-config', () => ({
  infra: (key: string) => serverConfiguration.values[key],
}));

vi.mock('@/lib/redis', () => ({
  cache: {
    get: (...args: unknown[]) => mockCacheGet(...args),
    set: (...args: unknown[]) => mockCacheSet(...args),
  },
  getRedisClient: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Must import after mocks
import { getVoiceCatalog } from '@/lib/voice-catalog';

describe('getVoiceCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serverConfiguration.values = {};
    mockCacheGet.mockResolvedValue(null);
    mockCacheSet.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('fixed-set providers', () => {
    it.each([
      ['google', ['Kore', 'Puck', 'Zephyr', 'Charon', 'Aoede', 'Fenrir']],
      ['qwen', ['longanhuan_v3.1', 'xunanchuan_v3.1', 'longanlingxin_v3.1', 'longanfengyue_v3.1']],
    ] as const)('lists %s voices without a key or a network request', async (provider, ids) => {
      vi.stubGlobal('fetch', () => {
        throw new Error('Unexpected network access');
      });
      const voices = await getVoiceCatalog(provider);
      expect(voices.map((voice) => voice.id).sort()).toEqual([...ids].sort());
    });

    it('returns verified official Fish voices without requesting generation', async () => {
      const catalog = await getVoiceCatalog('fish');
      expect(catalog).toHaveLength(8);
      expect(catalog).toContainEqual(
        expect.objectContaining({
          id: '536d3a5e000945adb7038665781a4aca',
          name: 'Ethan',
          gender: 'male',
        })
      );
      expect(catalog).toContainEqual(expect.objectContaining({ name: 'Sarah', gender: 'female' }));
    });
    it('returns static OpenAI voices', async () => {
      const catalog = await getVoiceCatalog('openai');

      expect(catalog.length).toBe(11);
      expect(catalog[0]).toMatchObject({ id: 'alloy', name: 'Alloy' });
      expect(catalog.find((v) => v.id === 'nova')).toBeDefined();
    });

    it('returns static Fal voices', async () => {
      const catalog = await getVoiceCatalog('fal');

      expect(catalog.length).toBe(9);
      expect(catalog[0]).toMatchObject({ id: 'Vivian', name: 'Vivian' });
    });

    it('returns Inworld voices for replicate', async () => {
      const catalog = await getVoiceCatalog('replicate');

      expect(catalog.length).toBe(4);
      expect(catalog[0]).toMatchObject({ id: 'Ashley', name: 'Ashley' });
      expect(catalog.find((v) => v.id === 'Dennis')).toBeDefined();
      expect(catalog.find((v) => v.id === 'Alex')).toBeDefined();
      expect(catalog.find((v) => v.id === 'Darlene')).toBeDefined();
    });

    it('returns static MiniMax voices', async () => {
      const catalog = await getVoiceCatalog('minimax');

      expect(catalog.length).toBe(12);
      expect(catalog[0]).toMatchObject({ id: 'Deep_Voice_Man', name: 'Deep Voice Man' });
    });

    it('returns configured local sidecar voices when no /voices endpoint is configured', async () => {
      serverConfiguration.values.ttsVoices = 'voice_a,voice_b';

      const catalog = await getVoiceCatalog('local');

      expect(catalog).toEqual([
        expect.objectContaining({ id: 'voice_a', name: 'Voice A' }),
        expect.objectContaining({ id: 'voice_b', name: 'Voice B' }),
      ]);
      expect(mockCacheSet).toHaveBeenCalledWith('tts:voicecatalog:local', catalog, 86400);
    });
  });

  describe('dynamic providers — Redis cache hit', () => {
    it('returns cached ElevenLabs catalog without API call', async () => {
      const cached = [{ id: 'v1', name: 'Voice 1', gender: 'female' }];
      mockCacheGet.mockResolvedValue(cached);

      const catalog = await getVoiceCatalog('elevenlabs', 'test-key');

      expect(catalog).toEqual(cached);
      expect(mockCacheGet).toHaveBeenCalledWith('tts:voicecatalog:elevenlabs');
    });

    it('returns cached Cartesia catalog without API call', async () => {
      const cached = [{ id: 'c1', name: 'Cartesia Voice' }];
      mockCacheGet.mockResolvedValue(cached);

      const catalog = await getVoiceCatalog('cartesia', 'test-key');

      expect(catalog).toEqual(cached);
      expect(mockCacheGet).toHaveBeenCalledWith('tts:voicecatalog:cartesia');
    });

    it('returns cached Hume catalog without API call', async () => {
      const cached = [{ id: 'h1', name: 'Hume Voice' }];
      mockCacheGet.mockResolvedValue(cached);

      const catalog = await getVoiceCatalog('hume', 'test-key');

      expect(catalog).toEqual(cached);
      expect(mockCacheGet).toHaveBeenCalledWith('tts:voicecatalog:hume');
    });
  });

  describe('dynamic providers — API fetch', () => {
    it('fetches ElevenLabs voices and caches result', async () => {
      const apiVoices = {
        voices: [
          {
            voice_id: 'el-1',
            name: 'Test Voice',
            category: 'premade',
            labels: { gender: 'female', age: 'young', accent: 'american', description: 'warm' },
          },
          {
            voice_id: 'el-2',
            name: 'Clone Voice',
            category: 'cloned',
            labels: { gender: 'male' },
          },
        ],
      };

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(apiVoices),
      } as Response);

      const catalog = await getVoiceCatalog('elevenlabs', 'test-key');

      // Should only return preset catalog voices
      expect(catalog.length).toBe(1);
      expect(catalog[0]).toMatchObject({
        id: 'el-1',
        name: 'Test Voice',
        gender: 'female',
        age: 'young',
        accent: 'american',
      });
      expect(mockCacheSet).toHaveBeenCalledWith('tts:voicecatalog:elevenlabs', catalog, 86400);

      vi.restoreAllMocks();
    });

    it('falls back to static pool on ElevenLabs API failure', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: false,
        status: 500,
      } as Response);

      const catalog = await getVoiceCatalog('elevenlabs', 'test-key');

      // Should return static VOICE_POOL mapped to ElevenLabs IDs
      expect(catalog.length).toBe(16);
      expect(catalog[0]).toMatchObject({ name: 'Adam' });

      vi.restoreAllMocks();
    });

    it('falls back to static pool when no API key for ElevenLabs', async () => {
      // Temporarily clear env
      const original = process.env.ELEVENLABS_API_KEY;
      delete process.env.ELEVENLABS_API_KEY;

      const catalog = await getVoiceCatalog('elevenlabs');

      expect(catalog.length).toBe(16);
      expect(catalog[0]).toMatchObject({ name: 'Adam' });

      process.env.ELEVENLABS_API_KEY = original;
    });

    it('fetches Cartesia voices and caches result', async () => {
      const apiVoices = [
        { id: 'cart-1', name: 'Cartesia Voice', gender: 'male', description: 'warm' },
      ];

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ data: apiVoices, has_more: false }),
      } as Response);

      const catalog = await getVoiceCatalog('cartesia', 'test-key');

      expect(catalog.length).toBe(1);
      expect(catalog[0]).toMatchObject({ id: 'cart-1', name: 'Cartesia Voice' });
      expect(mockCacheSet).toHaveBeenCalledWith('tts:voicecatalog:cartesia', catalog, 86400);

      vi.restoreAllMocks();
    });

    it('falls back to static pool on Cartesia API failure', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network error'));

      const catalog = await getVoiceCatalog('cartesia', 'test-key');

      expect(catalog.length).toBe(16); // CARTESIA_VOICE_POOL has 16 voices
      expect(catalog[0]).toMatchObject({ name: 'Clyde' });

      vi.restoreAllMocks();
    });

    it('fetches voices from the configured local sidecar', async () => {
      serverConfiguration.values.ttsBaseUrl = 'http://localhost:8000';
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            voices: [
              { id: 'speaker_a', label: 'Speaker A', gender: 'female', description: 'warm' },
              { id: 'speaker_b', name: 'Speaker B', gender: 'male' },
            ],
          }),
      } as Response);

      const catalog = await getVoiceCatalog('local');

      expect(globalThis.fetch).toHaveBeenCalledWith('http://localhost:8000/voices');
      expect(catalog).toEqual([
        { id: 'speaker_a', name: 'Speaker A', gender: 'female', description: 'warm' },
        { id: 'speaker_b', name: 'Speaker B', gender: 'male', description: undefined },
      ]);
      expect(mockCacheSet).toHaveBeenCalledWith('tts:voicecatalog:local', catalog, 86400);
    });
  });
});
