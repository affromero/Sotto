// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { KokoroProvider } from '@/lib/providers/tts/kokoro.provider';
import type { ProviderVoice } from '@/lib/providers/tts-voices';

const MULTILINGUAL_VOICES: ProviderVoice[] = [
  { id: 'pf_dora', name: 'Dora', gender: 'female', character: 'warm narrator' },
  { id: 'pm_alex', name: 'Alex', gender: 'male', character: 'clear explainer' },
  { id: 'af_heart', name: 'Heart', gender: 'female', character: 'friendly conversationalist' },
  { id: 'am_michael', name: 'Michael', gender: 'male', character: 'steady narrator' },
  { id: 'bf_emma', name: 'Emma', gender: 'female', character: 'calm narrator' },
  { id: 'ff_siwis', name: 'Siwis', gender: 'female', character: 'gentle narrator' },
];

function createProvider(voices: ProviderVoice[] = MULTILINGUAL_VOICES) {
  return new KokoroProvider(
    {
      endpoint: 'http://localhost:8000/tts',
      model: 'kokoro',
      voices,
    },
    {
      authenticatedFetch: async () => new Response(Buffer.from('wav')),
    }
  );
}

describe('KokoroProvider.getVoiceId', () => {
  it('filters voices by target language when selecting without an episodeId', () => {
    const provider = createProvider();
    expect(provider.getVoiceId('HOST', undefined, undefined, 'en')).toBe('af_heart');
    expect(provider.getVoiceId('EXPERT', undefined, undefined, 'en-US')).toBe('am_michael');
    expect(provider.getVoiceId('HOST', undefined, undefined, 'pt-BR')).toBe('pf_dora');
    expect(provider.getVoiceId('EXPERT', undefined, undefined, 'pt_BR')).toBe('pm_alex');
  });

  it('filters voices by target language when selecting an episode voice pair', () => {
    const provider = createProvider();
    const hostVoice = provider.getVoiceId('HOST', 'ep-123', undefined, 'en');
    const expertVoice = provider.getVoiceId('EXPERT', 'ep-123', undefined, 'en');
    expect(['a', 'b']).toContain(hostVoice[0]);
    expect(['a', 'b']).toContain(expertVoice[0]);
    expect(hostVoice).not.toBe(expertVoice);
  });

  it('handles languages with only a single voice in the pool', () => {
    const provider = createProvider();
    expect(provider.getVoiceId('HOST', 'ep-123', undefined, 'fr')).toBe('ff_siwis');
    expect(provider.getVoiceId('EXPERT', 'ep-123', undefined, 'fr')).toBe('ff_siwis');
  });

  it('uses the full pool only when no language was requested', () => {
    const provider = createProvider();
    expect(provider.getVoiceId('HOST')).toBe('pf_dora');
    expect(() => provider.getVoiceId('HOST', undefined, undefined, 'de')).toThrow(
      /No Kokoro voice/
    );
    expect(() => createProvider([]).getVoiceId('HOST')).toThrow(/No Kokoro voice/);
  });

  it('keeps both voices in language when tone matching cannot contrast genders', () => {
    const provider = createProvider(
      MULTILINGUAL_VOICES.filter((voice) => voice.gender === 'female')
    );
    const ids = ['GUEST', 'SKEPTIC'].map((speaker) =>
      provider.getVoiceId(speaker, 'episode', { tone: 'casual' }, 'en')
    );
    expect(ids.sort()).toEqual(['af_heart', 'bf_emma']);
  });
});
