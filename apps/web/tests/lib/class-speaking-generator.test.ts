import { tmpdir } from 'node:os';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { registerSpeakingReferencePublicationCases } from './classes/speaking/reference-publication-cases';
import { wave } from './providers/speech/responses';
import { detectAudioFormat, isRecognizedAudio } from '@/lib/audio-format';
import { MediaCleanupError } from '@/lib/audio/media-process';
import type { SourceDocuments } from '@/lib/providers/ai';
import { sampleTeaching } from '../helpers/learning/class-teaching';
import { authorizedLearnerExecution } from '../helpers/runtime/provider-execution';
import {
  emptyTeachingCriticFixture,
  shapeTeachingProviderFixture,
} from './classes/quality/intro-provider-fixture';

// ---- Hoisted mock handles ----

const {
  mockClassSectionCreate,
  mockSpeakingPromptCreateMany,
  mockSpeakingPromptFindMany,
  mockSpeakingPromptCreate,
  mockUserFindUnique,
} = vi.hoisted(() => {
  const classSectionCreate = vi.fn();
  const speakingPromptCreateMany = vi.fn();
  const speakingPromptFindMany = vi.fn();
  const speakingPromptCreate = vi.fn();
  const userFindUnique = vi.fn();
  return {
    mockClassSectionCreate: classSectionCreate,
    mockSpeakingPromptCreateMany: speakingPromptCreateMany,
    mockSpeakingPromptFindMany: speakingPromptFindMany,
    mockSpeakingPromptCreate: speakingPromptCreate,
    mockUserFindUnique: userFindUnique,
  };
});

const { mockGetAiKey } = vi.hoisted(() => ({ mockGetAiKey: vi.fn() }));
const { mockResolveCapturedLearningAi } = vi.hoisted(() => ({
  mockResolveCapturedLearningAi: vi.fn(),
}));
const { mockGetAiProviderMeta } = vi.hoisted(() => ({ mockGetAiProviderMeta: vi.fn() }));
const { mockTeachingResponse, mockBlindResponse } = vi.hoisted(() => ({
  mockTeachingResponse: vi.fn(),
  mockBlindResponse: vi.fn(),
}));
const { mockCreateAIProvider, mockGenerateResponse } = vi.hoisted(() => {
  const generateResponse = vi.fn();
  return {
    mockCreateAIProvider: vi.fn((..._args: unknown[]) => ({
      generateResponse: async (
        system: string,
        messages: Array<{ content: string }>,
        options: unknown
      ) => {
        const name = (options as { jsonSchema?: { name: string } })?.jsonSchema?.name;
        if (name === 'class_teaching_critic') return emptyTeachingCriticFixture(messages);
        if (name === 'class_teaching_adjudicator')
          return shapeTeachingProviderFixture(
            system,
            messages,
            options,
            await mockTeachingResponse(system, messages, options)
          );
        return name === 'class_section_quality'
          ? mockBlindResponse(system, messages, options)
          : generateResponse(system, messages, options);
      },
    })),
    mockGenerateResponse: generateResponse,
  };
});
const { mockLoadAndRender } = vi.hoisted(() => ({ mockLoadAndRender: vi.fn() }));
const { mockCanResolveTts, mockResolveTtsProvider } = vi.hoisted(() => ({
  mockCanResolveTts: vi.fn(),
  mockResolveTtsProvider: vi.fn(),
}));
const { mockGetAutoModelConfig } = vi.hoisted(() => ({ mockGetAutoModelConfig: vi.fn() }));
const { mockWriteStorageReference } = vi.hoisted(() => ({ mockWriteStorageReference: vi.fn() }));
const { mockSpeakingRepairSourceHash } = vi.hoisted(() => ({
  mockSpeakingRepairSourceHash: vi.fn(),
}));
const { mockLogUsage } = vi.hoisted(() => ({ mockLogUsage: vi.fn() }));

// ---- Module mocks ----

vi.mock('@/lib/prisma', () => {
  const database = {
    $queryRaw: async () => [],
    courseClass: {
      findUnique: async () => ({ status: 'GENERATING', attempt: 1, course: { userId: 'u1' } }),
    },
    classSection: {
      create: (...args: unknown[]) => mockClassSectionCreate(...args),
    },
    speakingPrompt: {
      createMany: (...args: unknown[]) => mockSpeakingPromptCreateMany(...args),
      findMany: (...args: unknown[]) => mockSpeakingPromptFindMany(...args),
      create: (...args: unknown[]) => mockSpeakingPromptCreate(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
    },
  };
  return {
    prisma: database,
    prismaUnfiltered: {
      ...database,
      $transaction: async (write: (db: typeof database) => Promise<unknown>) => write(database),
    },
  };
});

vi.mock('@/lib/byok', () => ({
  getAiKey: (...args: unknown[]) => mockGetAiKey(...args),
}));
vi.mock('@/lib/learning-ai', () => ({
  resolveCapturedLearningAi: (...args: unknown[]) => mockResolveCapturedLearningAi(...args),
  capturedLearningAiOptions: async (
    ai: { model: string; apiKey?: string; execution?: { sourceDocuments?: SourceDocuments } },
    scope?: { includeSourceDocuments?: boolean }
  ) => ({
    model: ai.model,
    apiKeyOverride: ai.apiKey,
    ...(scope?.includeSourceDocuments ? { sourceDocuments: ai.execution?.sourceDocuments } : {}),
  }),
}));

vi.mock('@/lib/providers/ai-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/providers/ai-registry')>()),
  getAiProviderMeta: (...args: unknown[]) => mockGetAiProviderMeta(...args),
}));

vi.mock('@/lib/providers/ai', () => ({
  createAIProvider: (...args: unknown[]) => mockCreateAIProvider(...args),
}));

vi.mock('@/lib/prompt-loader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/prompt-loader')>()),
  loadAndRender: (...args: unknown[]) => mockLoadAndRender(...args),
}));

vi.mock('@/lib/providers/tts', async (importOriginal) => ({
  selectTtsProviderId: (await importOriginal<typeof import('@/lib/providers/tts')>())
    .selectTtsProviderId,
  selectedTtsModel: (await importOriginal<typeof import('@/lib/providers/tts')>()).selectedTtsModel,
  isSpeechDisabled: (await importOriginal<typeof import('@/lib/providers/tts')>()).isSpeechDisabled,
  canResolveTts: (...args: unknown[]) => mockCanResolveTts(...args),
  resolveTtsProvider: (...args: unknown[]) => mockResolveTtsProvider(...args),
  getConfiguredTtsProviderId: () => null,
}));

vi.mock('@/lib/auto-model-config', () => ({
  getAutoModelConfig: (...args: unknown[]) => mockGetAutoModelConfig(...args),
}));

vi.mock('@/lib/sidedoor/storage/core/storage-write', () => ({
  writeStorageReference: (...args: unknown[]) => mockWriteStorageReference(...args),
}));
vi.mock('@/lib/sidedoor/storage/core/speaking-storage', () => ({
  captureSpeakingPromptStorage: vi.fn(),
}));
vi.mock('@/lib/classes/help/lifecycle/prerequisite-ownership', () => ({
  capturePrerequisiteOwnership: async (...args: [unknown, string, string, string]) => ({
    instanceId: 'instance',
    scopes: [
      { subjectId: `profile:${args[3]}`, generation: 1 },
      { subjectId: `class:${args[1]}`, generation: 2 },
    ],
  }),
}));
vi.mock('@/lib/classes/repair/speaking-repair-source', () => ({
  speakingRepairSourceHash: (...args: unknown[]) => mockSpeakingRepairSourceHash(...args),
}));

vi.mock('@/lib/usage-logger', () => ({
  logUsage: (...args: unknown[]) => mockLogUsage(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// ---- Import under test (must come AFTER vi.mock calls) ----

import {
  generateClassSpeaking,
  composeSpeakingPrompts,
  sealInitialA1SpeakingReview,
  materializeInitialA1SpeakingReview,
} from '@/lib/class-speaking-generator';
import { captureGenerationFailure } from '@/lib/classes/quality/generation-failure';
import type { ClassSpeakingParams } from '@/lib/class-speaking-generator';

// ---- Fixtures ----

const SAMPLE_PHRASES_JSON = JSON.stringify({
  prompts: [
    {
      targetPhrase: 'Hola, ¿cómo estás?',
      translation: 'Hello, how are you?',
      ipa: 'ˈola ˈkomo esˈtas',
    },
    { targetPhrase: 'Me llamo Ana.', translation: 'My name is Ana.', ipa: 'me ˈʎamo ˈana' },
    { targetPhrase: 'Buenos días.', translation: 'Good morning.', ipa: 'ˈbwenos ˈdias' },
    { targetPhrase: 'Hasta luego.', translation: 'See you later.', ipa: 'ˈasta ˈlweɣo' },
  ],
});

const PARAMS: ClassSpeakingParams = {
  execution: authorizedLearnerExecution('u1'),
  userId: 'u1',
  classId: 'class-1',
  level: 'A1',
  nativeLang: 'en',
  targetLang: 'es',
  objective: 'Practice everyday greetings',
  targetVocab: [
    { lemma: 'hola', gloss: 'hello' },
    { lemma: 'buenos días', gloss: 'good morning' },
  ],
};

// ---- Helpers ----

const mockGenerateSpeech = vi.fn();
const mockGetVoiceId = vi.fn(() => 'voice-abc');

function setupHappyPath({ withTts = true }: { withTts?: boolean } = {}) {
  mockTeachingResponse.mockImplementation(async (_system, messages) => ({
    content: JSON.stringify({
      items: JSON.parse(messages[0].content).items.map((item: { index: number }) => ({
        index: item.index,
        acceptable: true,
        issues: [],
        feedback: [],
      })),
    }),
    model: 'm',
  }));

  mockGetAiKey.mockResolvedValue({ provider: 'anthropic', apiKey: 'k' });
  mockResolveCapturedLearningAi.mockResolvedValue({
    provider: 'anthropic',
    model: 'm',
    apiKey: 'k',
    execution: PARAMS.execution,
  });
  mockGetAiProviderMeta.mockReturnValue({ defaultModel: 'm' });
  mockUserFindUnique.mockResolvedValue({ preferredTtsModel: null });
  mockLoadAndRender.mockReturnValue('You are a speaking prompt author.');
  mockGenerateResponse.mockResolvedValue({
    content: SAMPLE_PHRASES_JSON,
    inputTokens: 50,
    outputTokens: 100,
    model: 'm',
  });
  mockCanResolveTts.mockResolvedValue(withTts);
  if (withTts) {
    mockGetAutoModelConfig.mockResolvedValue({
      model: {
        aiProvider: 'anthropic',
        aiModel: 'claude-haiku-4-5-20251001',
        ttsProvider: 'elevenlabs',
        ttsModel: 'eleven_multilingual_v2',
        sttProvider: 'openai',
        sttModel: 'whisper-1',
      },
    });
    mockGenerateSpeech.mockResolvedValue(Buffer.from('audio'));
    mockResolveTtsProvider.mockResolvedValue({
      provider: { generateSpeech: mockGenerateSpeech, getVoiceId: mockGetVoiceId },
      source: 'credential',
      providerId: 'elevenlabs',
    });
    mockWriteStorageReference.mockResolvedValue('https://storage.example/speaking-ref/prompt.mp3');
  }
  mockClassSectionCreate.mockResolvedValue({ id: 'section-1' });
  mockSpeakingPromptCreateMany.mockResolvedValue({ count: 4 });
  mockSpeakingPromptFindMany.mockResolvedValue(
    Array.from({ length: 4 }, (_, index) => ({ id: `prompt-${index + 1}` }))
  );
  mockSpeakingPromptCreate.mockImplementation(async ({ data }) => ({ id: `prompt-${data.order}` }));
}

// ---- Tests ----

registerSpeakingReferencePublicationCases(mockWriteStorageReference);

describe('generateClassSpeaking', () => {
  it('does not generate replacement speech without an admitted snapshot of saved work', async () => {
    setupHappyPath({ withTts: true });
    await expect(generateClassSpeaking({ ...PARAMS, repair: true })).rejects.toThrow(
      'Speaking repair requires a durable staging operation.'
    );
    expect(mockGenerateResponse).not.toHaveBeenCalled();
    expect(mockClassSectionCreate).not.toHaveBeenCalled();
  });

  it('does not save replacement prompts when saved speaking work changes during generation', async () => {
    setupHappyPath({ withTts: false });
    mockSpeakingRepairSourceHash.mockResolvedValueOnce('admitted').mockResolvedValueOnce('changed');
    await expect(
      generateClassSpeaking({
        ...PARAMS,
        repair: true,
        execution: {
          ...PARAMS.execution,
          speakingRepairSourceHash: 'admitted',
          stageClassSpeaking: vi.fn(),
          verifySpeakingReferenceStage: vi.fn(),
          sealClassSpeaking: vi.fn(),
        },
      })
    ).rejects.toThrow('The saved speaking material changed during repair.');
    expect(mockClassSectionCreate).not.toHaveBeenCalled();
  });

  it('binds reviewed beginner phrases to saved prompt IDs and the exact teaching', async () => {
    setupHappyPath({ withTts: false });
    mockResolveCapturedLearningAi.mockImplementation(async (_userId, execution) => ({
      provider: 'anthropic',
      model: 'm',
      apiKey: 'k',
      execution,
    }));
    const teaching = structuredClone(sampleTeaching);
    const execution = { ...PARAMS.execution, initialA1Class: true };
    const result = await generateClassSpeaking({
      ...PARAMS,
      execution,
      teaching,
      ttsProvider: null,
      referenceAudioRequired: false,
      reviewCourseId: 'course-1',
    });
    expect(result.reviewReceipt).toBeDefined();
    const seed = { teaching };
    const expected = {
      classId: 'class-1',
      courseId: 'course-1',
      userId: 'u1',
      attempt: 1,
      level: PARAMS.level,
      nativeLang: PARAMS.nativeLang,
      targetLang: PARAMS.targetLang,
      objective: PARAMS.objective,
      targetVocab: PARAMS.targetVocab,
      ttsProvider: null,
      referenceAudioRequired: false,
    };
    expect(() =>
      sealInitialA1SpeakingReview(seed, teaching, result.reviewReceipt!, {
        ...expected,
        objective: 'Changed objective',
      })
    ).toThrow();
    sealInitialA1SpeakingReview(seed, teaching, result.reviewReceipt!, expected);
    const proof = materializeInitialA1SpeakingReview(seed, expected);
    expect(proof.prompts.map((prompt) => prompt.id)).toEqual([
      'prompt-1',
      'prompt-2',
      'prompt-3',
      'prompt-4',
    ]);
    expect(
      proof.prompts.every(
        (prompt) => prompt.referenceTtsUrl === null && prompt.learningObjectives === null
      )
    ).toBe(true);
    teaching.explanation = 'Changed after review';
    expect(() => materializeInitialA1SpeakingReview(seed, expected)).toThrow();
  });
  it('binds each reviewed phrase to the reference audio published for its prompt', async () => {
    setupHappyPath({ withTts: true });
    mockResolveCapturedLearningAi.mockImplementation(async (_userId, execution) => ({
      provider: 'anthropic',
      model: 'm',
      apiKey: 'k',
      execution,
    }));
    mockGenerateSpeech.mockImplementation(async ({ text }) => Buffer.from(text));
    mockWriteStorageReference.mockImplementation(async ({ prefix }) => `stored:${prefix}`);
    const teaching = structuredClone(sampleTeaching);
    const result = await generateClassSpeaking({
      ...PARAMS,
      execution: { ...PARAMS.execution, initialA1Class: true },
      teaching,
      ttsProvider: 'cartesia',
      referenceAudioRequired: true,
      reviewCourseId: 'course-1',
    });
    const seed = { teaching };
    const scope = {
      classId: 'class-1',
      courseId: 'course-1',
      userId: 'u1',
      attempt: 1,
      level: PARAMS.level,
      nativeLang: PARAMS.nativeLang,
      targetLang: PARAMS.targetLang,
      objective: PARAMS.objective,
      targetVocab: PARAMS.targetVocab,
      ttsProvider: 'cartesia' as const,
      referenceAudioRequired: true,
    };
    sealInitialA1SpeakingReview(seed, teaching, result.reviewReceipt!, scope);
    const proof = materializeInitialA1SpeakingReview(seed, scope);
    for (const [index, prompt] of proof.prompts.entries()) {
      const published = mockWriteStorageReference.mock.calls[index]![0];
      expect(prompt.referenceTtsUrl).toBe(`stored:speaking-ref/${prompt.id}`);
      expect(Buffer.from(published.body).toString()).toBe(prompt.targetPhrase);
    }
  });

  it('rejects a changed lesson during optional reference audio generation', async () => {
    setupHappyPath({ withTts: true });
    mockResolveCapturedLearningAi.mockImplementation(async (_userId, execution) => ({
      provider: 'anthropic',
      model: 'm',
      apiKey: 'k',
      execution,
    }));
    const teaching = structuredClone(sampleTeaching);
    mockGenerateSpeech.mockImplementation(async () => {
      teaching.explanation = 'Changed while generating audio';
      return Buffer.from('audio');
    });
    await expect(
      generateClassSpeaking({
        ...PARAMS,
        execution: { ...PARAMS.execution, initialA1Class: true },
        teaching,
        ttsProvider: 'cartesia',
        referenceAudioRequired: false,
        reviewCourseId: 'course-1',
      })
    ).rejects.toThrow('speaking review is no longer valid');
    expect(mockClassSectionCreate).not.toHaveBeenCalled();
  });
  it('uses original PDF material for phrase authoring without attaching it to independent reviews', async () => {
    setupHappyPath({ withTts: false });
    const sourceDocuments: SourceDocuments = {
      parts: [
        {
          type: 'document',
          mediaType: 'application/pdf',
          name: 'Workbook.pdf',
          data: Buffer.from('%PDF-1.7'),
        },
      ],
      validate: async () => {},
    };
    mockResolveCapturedLearningAi.mockResolvedValue({
      provider: 'anthropic',
      model: 'm',
      execution: { ...PARAMS.execution, sourceDocuments },
    });
    await generateClassSpeaking(PARAMS);
    expect(mockGenerateResponse.mock.calls[0][2].sourceDocuments).toBe(sourceDocuments);
    for (const request of mockTeachingResponse.mock.calls)
      expect(request[2]?.sourceDocuments).toBeUndefined();
  });
  it('omits optional reference audio when the learner explicitly disables speech', async () => {
    setupHappyPath({ withTts: true });
    mockUserFindUnique.mockResolvedValue({
      preferredTtsProvider: 'disabled',
      preferredTtsModel: null,
    });
    mockGenerateSpeech.mockRejectedValue(new Error('Disabled speech must not dispatch'));
    const result = await generateClassSpeaking(PARAMS);
    expect(result).toEqual({ sectionId: 'section-1' });
    expect(mockResolveTtsProvider).not.toHaveBeenCalled();
    expect(mockWriteStorageReference).not.toHaveBeenCalled();
  });

  it('renders required reference audio with the personal local model instead of the cloud default', async () => {
    setupHappyPath({ withTts: true });
    mockUserFindUnique.mockResolvedValue({
      preferredTtsProvider: 'local',
      preferredTtsModel: 'piper-de',
    });
    const result = await generateClassSpeaking({ ...PARAMS, referenceAudioRequired: true });
    expect(result).toEqual({ sectionId: 'section-1' });
    expect(mockResolveTtsProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedProvider: 'local',
        requestedModel: 'piper-de',
      })
    );
  });

  it('preserves an explicitly requested cloud provider despite a personal local preference', async () => {
    setupHappyPath({ withTts: true });
    mockUserFindUnique.mockResolvedValue({
      preferredTtsProvider: 'local',
      preferredTtsModel: 'piper-de',
    });
    await generateClassSpeaking({
      ...PARAMS,
      ttsProvider: 'cartesia',
      referenceAudioRequired: true,
    });
    expect(mockResolveTtsProvider).toHaveBeenCalledWith(
      expect.objectContaining({ requestedProvider: 'cartesia', requestedModel: undefined })
    );
  });

  it('surfaces a selected local service error without selecting another speech provider', async () => {
    setupHappyPath({ withTts: true });
    mockUserFindUnique.mockResolvedValue({
      preferredTtsProvider: 'local',
      preferredTtsModel: 'piper-de',
    });
    mockGenerateSpeech.mockRejectedValue(new Error('Local TTS sidecar error (503)'));
    await expect(
      generateClassSpeaking({ ...PARAMS, referenceAudioRequired: true })
    ).rejects.toThrow(/Local TTS/);
    expect(mockClassSectionCreate).not.toHaveBeenCalled();
    expect(
      mockResolveTtsProvider.mock.calls.every(([options]) => options.requestedProvider === 'local')
    ).toBe(true);
  });

  it('surfaces required reference audio failure instead of publishing incomplete speaking', async () => {
    setupHappyPath({ withTts: true });
    mockResolveTtsProvider.mockRejectedValue(new Error('Selected TTS provider is unavailable'));
    await expect(
      generateClassSpeaking({ ...PARAMS, ttsProvider: 'cartesia', referenceAudioRequired: true })
    ).rejects.toThrow(/unavailable/);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserFindUnique.mockResolvedValue({ preferredTtsModel: null });
  });

  describe('happy path', () => {
    it('returns { sectionId } on success', async () => {
      setupHappyPath();

      const result = await generateClassSpeaking(PARAMS);

      expect(result).toEqual({ sectionId: 'section-1' });
    });

    it('creates a SPEAKING ClassSection with status READY and correct seed', async () => {
      setupHappyPath();

      await generateClassSpeaking(PARAMS);

      expect(mockClassSectionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            classId: 'class-1',
            skill: 'SPEAKING',
            attempt: 1,
            seed: 'class-1-SPEAKING-1',
            status: 'READY',
            spec: { objective: 'Practice everyday greetings' },
            generatedAt: expect.any(Date),
          }),
        })
      );
    });

    it('creates 4 SpeakingPrompt rows ordered 1..4', async () => {
      setupHappyPath();

      await generateClassSpeaking(PARAMS);

      expect(mockSpeakingPromptCreateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({
              sectionId: 'section-1',
              order: 1,
              targetPhrase: 'Hola, ¿cómo estás?',
            }),
            expect.objectContaining({
              sectionId: 'section-1',
              order: 2,
              targetPhrase: 'Me llamo Ana.',
            }),
            expect.objectContaining({
              sectionId: 'section-1',
              order: 3,
              targetPhrase: 'Buenos días.',
            }),
            expect.objectContaining({
              sectionId: 'section-1',
              order: 4,
              targetPhrase: 'Hasta luego.',
            }),
          ]),
        })
      );
    });

    it('calls the LLM with the correct speaking prompt template', async () => {
      setupHappyPath();

      await generateClassSpeaking(PARAMS);

      expect(mockLoadAndRender).toHaveBeenCalledWith(
        'speaking/generate-speaking-prompts.md',
        expect.objectContaining({
          COUNT: '4',
          LEVEL: 'A1',
          NATIVE: 'en',
          TARGET: 'es',
          OBJECTIVE: 'Practice everyday greetings',
        })
      );
    });

    it('logs usage for the LLM call', async () => {
      setupHappyPath();

      await generateClassSpeaking(PARAMS);

      expect(mockLogUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'class-speaking-prompts',
          userId: 'u1',
          model: 'm',
        })
      );
    });

    it('creates prompt rows before publishing owned reference audio', async () => {
      setupHappyPath({ withTts: true });

      await generateClassSpeaking(PARAMS);

      const call = mockSpeakingPromptCreateMany.mock.calls[0][0];
      const firstPrompt = call.data[0];
      expect(firstPrompt.referenceTtsUrl).toBeNull();
      expect(mockWriteStorageReference).toHaveBeenCalledTimes(4);
    });

    it('stores a WAV speaking reference with the matching content type', async () => {
      setupHappyPath();
      mockGenerateSpeech.mockResolvedValueOnce(wave);
      await generateClassSpeaking(PARAMS);
      expect(mockWriteStorageReference).toHaveBeenCalledWith(
        expect.objectContaining({
          prefix: 'speaking-ref/prompt-1',
          extension: 'wav',
          contentType: 'audio/wav',
          body: wave,
        })
      );
    });

    it('encodes a repair reference as MP3 before sealing the audio for range playback', async () => {
      setupHappyPath();
      mockGenerateSpeech.mockResolvedValueOnce(wave);
      const prompts = await composeSpeakingPrompts({
        ...PARAMS,
        refId: 'repair',
        referenceAudioRequired: true,
        execution: { ...PARAMS.execution, speakingRepairSourceHash: 'admitted' },
      });
      const audio = Buffer.from(prompts[0]!.referenceTtsAudio!);
      expect(isRecognizedAudio(audio)).toBe(true);
      expect(detectAudioFormat(audio).mime).toBe('audio/mpeg');
    });

    it('preserves unresolved media cleanup even for optional speaking audio', async () => {
      setupHappyPath();
      const failure = new MediaCleanupError({ cause: new Error('Unconfirmed process exit') });
      mockGenerateSpeech.mockRejectedValueOnce(failure);
      let retained = false;
      await expect(
        composeSpeakingPrompts({
          ...PARAMS,
          refId: 'repair',
          referenceAudioRequired: false,
          execution: {
            ...PARAMS.execution,
            speakingRepairSourceHash: 'admitted',
            isolatedWorkspace: {
              directory: tmpdir(),
              markCleanupUnconfirmed: () => {
                retained = true;
              },
            },
          },
        })
      ).rejects.toBe(failure);
      expect(retained).toBe(true);
    });

    it('publishes reference audio against the canonical prompt consumer', async () => {
      setupHappyPath({ withTts: true });

      await generateClassSpeaking(PARAMS);

      expect(mockWriteStorageReference).toHaveBeenCalledWith(
        expect.objectContaining({ prefix: 'speaking-ref/prompt-1', contentType: 'audio/mpeg' })
      );
    });

    it('rejects a changed learner before admitting reference audio', async () => {
      setupHappyPath({ withTts: true });
      let actor = 'u1';
      await generateClassSpeaking({
        ...PARAMS,
        execution: { userId: 'u1', authorize: async () => ({ userId: actor }) },
      });
      actor = 'another-learner';
      const published = mockWriteStorageReference.mock.calls[0]![0];
      await expect(published.captureAdmission({})).rejects.toThrow(
        'Speaking reference recipient changed'
      );
    });
  });

  describe('when canResolveTts is false', () => {
    it('still creates 4 prompts with null referenceTtsUrl', async () => {
      setupHappyPath({ withTts: false });

      const result = await generateClassSpeaking(PARAMS);

      expect(result).toEqual({ sectionId: 'section-1' });
      expect(mockResolveTtsProvider).not.toHaveBeenCalled();
      expect(mockWriteStorageReference).not.toHaveBeenCalled();

      const call = mockSpeakingPromptCreateMany.mock.calls[0][0];
      expect(call.data).toHaveLength(4);
      for (const row of call.data) {
        expect(row.referenceTtsUrl).toBeNull();
      }
    });
  });

  describe('TTS failure is non-fatal', () => {
    it('fails first-A1 review when reference storage has an unknown outcome', async () => {
      setupHappyPath({ withTts: true });
      mockResolveCapturedLearningAi.mockImplementation(async (_userId, execution) => ({
        provider: 'anthropic',
        model: 'm',
        apiKey: 'k',
        execution,
      }));
      mockWriteStorageReference.mockRejectedValue(new Error('Storage outcome unknown'));
      await expect(
        generateClassSpeaking({
          ...PARAMS,
          execution: { ...PARAMS.execution, initialA1Class: true },
          teaching: structuredClone(sampleTeaching),
          ttsProvider: 'cartesia',
          referenceAudioRequired: false,
          reviewCourseId: 'course-1',
        })
      ).rejects.toThrow('Storage outcome unknown');
    });

    it('stops optional reference generation when the operation is cancelled', async () => {
      setupHappyPath({ withTts: true });
      const controller = new AbortController();
      mockGenerateSpeech.mockImplementation(async () => {
        controller.abort(new Error('Speaking generation cancelled'));
        throw new Error('TTS interrupted');
      });
      await expect(
        generateClassSpeaking({
          ...PARAMS,
          execution: { ...PARAMS.execution, signal: controller.signal },
        })
      ).rejects.toThrow('Speaking generation cancelled');
      expect(mockClassSectionCreate).not.toHaveBeenCalled();
    });

    it('stops optional reference publication when the operation is cancelled', async () => {
      setupHappyPath({ withTts: true });
      const controller = new AbortController();
      mockWriteStorageReference.mockImplementation(async () => {
        controller.abort(new Error('Speaking publication cancelled'));
        throw new Error('Storage interrupted');
      });
      await expect(
        generateClassSpeaking({
          ...PARAMS,
          execution: { ...PARAMS.execution, signal: controller.signal },
        })
      ).rejects.toThrow('Speaking publication cancelled');
    });

    it('creates prompts with null referenceTtsUrl when TTS throws', async () => {
      setupHappyPath({ withTts: true });
      mockResolveTtsProvider.mockRejectedValue(new Error('TTS provider unavailable'));

      const result = await generateClassSpeaking(PARAMS);

      expect(result).toEqual({ sectionId: 'section-1' });
      const call = mockSpeakingPromptCreateMany.mock.calls[0][0];
      for (const row of call.data) {
        expect(row.referenceTtsUrl).toBeNull();
      }
    });

    it('keeps prompts usable when owned storage publication fails', async () => {
      setupHappyPath({ withTts: true });
      mockWriteStorageReference.mockRejectedValue(new Error('Storage publication failed'));

      const result = await generateClassSpeaking(PARAMS);

      expect(result).toEqual({ sectionId: 'section-1' });
      const call = mockSpeakingPromptCreateMany.mock.calls[0][0];
      for (const row of call.data) {
        expect(row.referenceTtsUrl).toBeNull();
      }
    });
  });

  describe('error paths', () => {
    it('throws when there is no BYOK key and no local agent configured', async () => {
      mockResolveCapturedLearningAi.mockRejectedValue(new Error('No AI provider available'));
      await expect(generateClassSpeaking(PARAMS)).rejects.toThrow(/AI provider/i);
    });

    it('throws when the provider has no default model', async () => {
      mockResolveCapturedLearningAi.mockRejectedValue(new Error('No default AI model configured'));

      await expect(generateClassSpeaking(PARAMS)).rejects.toThrow(/No default AI model/);
    });

    it('throws when LLM response is not valid JSON and produces no phrases', async () => {
      setupHappyPath();
      mockGetAiKey.mockResolvedValue({ provider: 'anthropic', apiKey: 'k' });
      mockGetAiProviderMeta.mockReturnValue({ defaultModel: 'm' });
      mockLoadAndRender.mockReturnValue('system prompt');
      mockGenerateResponse.mockResolvedValue({
        content: 'not valid json at all',
        inputTokens: 10,
        outputTokens: 10,
        model: 'm',
      });
      mockCanResolveTts.mockResolvedValue(false);

      await expect(generateClassSpeaking(PARAMS)).rejects.toThrow(/usable phrases/);
    });

    it('throws when LLM response JSON contains no valid phrase objects', async () => {
      mockGetAiKey.mockResolvedValue({ provider: 'anthropic', apiKey: 'k' });
      mockGetAiProviderMeta.mockReturnValue({ defaultModel: 'm' });
      mockLoadAndRender.mockReturnValue('system prompt');
      mockGenerateResponse.mockResolvedValue({
        content: JSON.stringify({ prompts: [{ bad: 'shape' }, { also: 'bad' }] }),
        inputTokens: 10,
        outputTokens: 10,
        model: 'm',
      });
      mockCanResolveTts.mockResolvedValue(false);

      await expect(generateClassSpeaking(PARAMS)).rejects.toThrow(/usable phrases/);
    });
  });

  describe('JSON fence stripping', () => {
    it('parses phrases correctly when LLM wraps output in markdown fences', async () => {
      setupHappyPath({ withTts: false });
      mockGenerateResponse.mockResolvedValue({
        content: '```json\n' + SAMPLE_PHRASES_JSON + '\n```',
        inputTokens: 50,
        outputTokens: 100,
        model: 'm',
      });

      const result = await generateClassSpeaking(PARAMS);

      expect(result).toEqual({ sectionId: 'section-1' });
      expect(mockSpeakingPromptCreateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({ targetPhrase: 'Hola, ¿cómo estás?' }),
          ]),
        })
      );
    });
  });
});

describe('composeSpeakingPrompts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prepares initial A1 speaking practice without assuming target-language knowledge', async () => {
    setupHappyPath();
    const { loadAndRender } =
      await vi.importActual<typeof import('@/lib/prompt-loader')>('@/lib/prompt-loader');
    mockLoadAndRender.mockImplementation(loadAndRender);
    await composeSpeakingPrompts({
      ...PARAMS,
      level: 'A1',
      nativeLang: 'es',
      targetLang: 'ru',
      execution: { ...PARAMS.execution, initialA1Class: true },
      refId: 'class-1',
    });
    expect(mockGenerateResponse.mock.calls[0][0]).toContain('do not assume prior ru knowledge');
  });

  it('uses the accepted class teaching in the speaking task and its quality review', async () => {
    setupHappyPath();
    const note = 'Practise buying a train ticket.';
    await composeSpeakingPrompts({ ...PARAMS, refId: 'class-1', teaching: sampleTeaching, note });
    expect(mockGenerateResponse.mock.calls[0][0]).toContain(JSON.stringify(sampleTeaching));
    const review = JSON.parse(mockTeachingResponse.mock.calls[0][1][0].content);
    expect(review.lessonContext.teaching).toEqual(sampleTeaching);
    expect(review.lessonContext.learnerContext).toBe(note);
  });

  it('returns composed prompts (with reference TTS) without persisting a class section', async () => {
    setupHappyPath();

    const prompts = await composeSpeakingPrompts({
      execution: authorizedLearnerExecution('u1'),
      userId: 'u1',
      level: 'A1',
      nativeLang: 'en',
      targetLang: 'es',
      objective: 'Practice everyday greetings',
      targetVocab: [{ lemma: 'hola', gloss: 'hello' }],
      refId: 'practice-1',
    });

    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts[0]).toMatchObject({
      targetPhrase: expect.any(String),
      translation: expect.any(String),
    });
    // The content core must NOT create class rows — that is the caller's job.
    expect(mockClassSectionCreate).not.toHaveBeenCalled();
    expect(mockSpeakingPromptCreateMany).not.toHaveBeenCalled();
  });

  it('returns generated reference audio for publication after persistence', async () => {
    setupHappyPath();

    const prompts = await composeSpeakingPrompts({
      execution: authorizedLearnerExecution('u1'),
      userId: 'u1',
      level: 'A1',
      nativeLang: 'en',
      targetLang: 'es',
      objective: 'Practice everyday greetings',
      targetVocab: [{ lemma: 'hola', gloss: 'hello' }],
      refId: 'practice-1',
    });

    expect(prompts[0]?.referenceTtsAudio?.byteLength).toBeGreaterThan(0);
  });

  it('rejects an invalid optional phonetic transcription before creating reference audio', async () => {
    setupHappyPath();
    const phrases = JSON.parse(SAMPLE_PHRASES_JSON).prompts;
    phrases[0].ipa = false;
    mockGenerateResponse.mockResolvedValue({
      content: JSON.stringify({ prompts: phrases }),
      model: 'm',
    });
    const error = await composeSpeakingPrompts({
      execution: authorizedLearnerExecution('u1'),
      userId: 'u1',
      level: 'A1',
      nativeLang: 'en',
      targetLang: 'es',
      objective: 'Practice everyday greetings',
      targetVocab: [{ lemma: 'hola', gloss: 'hello' }],
      refId: 'practice-1',
    }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect(
      captureGenerationFailure(error).attemptFailures?.map((attempt) => ({
        type: attempt.type,
        attempt: attempt.attempt,
      }))
    ).toEqual([
      { type: 'structure', attempt: 1 },
      { type: 'structure', attempt: 2 },
    ]);
    expect(mockResolveTtsProvider).not.toHaveBeenCalled();
    expect(mockClassSectionCreate).not.toHaveBeenCalled();
  });
});
