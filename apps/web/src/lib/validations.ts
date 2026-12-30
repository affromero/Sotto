import { z } from 'zod';
import {
  preparationReviewEffortSchema,
  preparationReviewModeSchema,
} from './classes/preparation/review-policy';
import { placementConfirmRequestSchema, vocabularySupportSchema } from '@sotto/shared';
import { isAnimalSlug } from './avatars';
import { credentialSelectionEnvelopeSchema } from '@/lib/sidedoor/credentials/config/credential-selection-contract';

/**
 * Discovery chat message validation
 */
export const discoveryMessageSchema = z.object({
  content: z.string().min(1).max(5000),
  episodeId: z.string().optional(),
});

/**
 * Episode creation validation — canonical schema lives in @sotto/shared
 */
export { createEpisodeSchema } from '@sotto/shared';

const explicitTtsProviderSchema = z.enum([
  'elevenlabs',
  'openai',
  'cartesia',
  'fish',
  'hume',
  'fal',
  'replicate',
  'minimax',
  'mistral',
  'google',
  'qwen',
  'kokoro',
  'local',
]);

const agentProviderSchema = z.enum(['claude-code', 'codex', 'openclaw', 'hermes', 'custom']);

/**
 * Private agent-output ingestion. This is intentionally separate from generic
 * episode creation so local agents can post source material without exposing a
 * social or public sharing surface.
 */
export const agentIngestionSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    topic: z.string().trim().min(1).max(5000).optional(),
    content: z.string().trim().min(1).max(120000),
    idempotencyKey: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .optional(),
    sourceUrl: z.string().url().optional(),
    durationTarget: z.number().int().min(1).max(40).optional(),
    depth: z.enum(['eli5', 'quick_overview', 'standard', 'deep_dive']).optional(),
    audienceLevel: z.enum(['beginner', 'intermediate', 'expert', 'general']).optional(),
    tone: z.string().trim().min(1).max(80).optional(),
    focusAreas: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
    agent: z
      .object({
        provider: agentProviderSchema,
        name: z.string().trim().min(1).max(80),
        model: z.string().trim().min(1).max(120).optional(),
        runId: z.string().trim().min(1).max(200).optional(),
      })
      .strict(),
    aiModel: z.string().trim().min(1).max(160).optional(),
    ttsProvider: explicitTtsProviderSchema,
    ttsModel: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

/**
 * Script turn update validation
 */
export const updateScriptSchema = z.object({
  turns: z
    .array(
      z.object({
        speaker: z.string().min(1).max(50),
        text: z.string().min(1).max(10000),
        direction: z.string().optional(),
      })
    )
    .min(1),
});

/**
 * Interaction (Q&A during playback) validation
 */
export const interactionSchema = z.object({
  question: z.string().min(1).max(2000),
  timestamp: z.number().min(0),
});

/**
 * Episode update validation
 */
export const updateEpisodeSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    topic: z.string().min(1).max(5000).optional(),
    visibility: z.enum(['UNLISTED', 'PRIVATE']).optional(),
  })
  .strict();

/**
 * User profile update validation
 */
/**
 * Household profile schemas. A profile name reuses the User.name trim/length
 * rules; the avatar is one of the preset animal slugs (validated against the
 * registry, never a free string).
 */
const profileNameSchema = z
  .string()
  .transform((val) => val.trim())
  .pipe(z.string().min(1).max(100));

const avatarSlugSchema = z.string().refine(isAnimalSlug, 'Unknown avatar');

export const createProfileSchema = z
  .object({
    name: profileNameSchema,
    avatarSlug: avatarSlugSchema.optional(),
  })
  .strict();

export const updateProfileSchema = z
  .object({
    name: profileNameSchema.optional(),
    avatarSlug: avatarSlugSchema.optional(),
  })
  .strict();

export const switchProfileSchema = z
  .object({
    profileId: z.string().min(1),
  })
  .strict();

/**
 * Pagination query validation
 */
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/**
 * API key creation validation
 */
export const createApiKeySchema = z.object({
  name: z.string().min(1).max(100),
});

/**
 * Voice preview validation
 */
export const voicePreviewSchema = z.object({
  voiceId: z.string().min(1),
  text: z.string().min(1).max(500),
  provider: z
    .enum([
      'elevenlabs',
      'hume',
      'cartesia',
      'fish',
      'openai',
      'fal',
      'replicate',
      'minimax',
      'mistral',
      'google',
      'qwen',
      'kokoro',
      'deepgram',
      'rime',
      'playht',
      'local',
    ])
    .refine((value) => value.length > 0),
});

/**
 * Custom tag input (for "Other" free-text sub-interests)
 */
export const customTagSchema = z.object({
  name: z
    .string()
    .min(2, 'Custom interest must be at least 2 characters')
    .max(60, 'Custom interest must be at most 60 characters')
    .transform((s) => s.trim()),
  parentSlug: z.string().min(1, 'Parent category is required'),
});

/**
 * Onboarding interests validation
 */
export const onboardingInterestsSchema = z.object({
  tagIds: z.array(z.string()).max(20),
  customTags: z.array(customTagSchema).max(10).default([]),
});

/**
 * Import episode validation
 */
export const importEpisodeSchema = z.object({
  title: z.string().max(200).optional(),
  topic: z.string().max(5000).optional(),
  sourcePlatform: z.string().min(1).max(50),
  sttProvider: z
    .enum([
      'openai',
      'elevenlabs',
      'together',
      'google',
      'deepgram',
      'assemblyai',
      'cartesia',
      'groq',
      'gladia',
      'speechmatics',
      'local',
    ])
    .optional(),
  sttModel: z.string().max(100).optional(),
});

/**
 * Resolve interaction validation (helpful feedback)
 */
export const resolveInteractionSchema = z.object({
  helpful: z.boolean(),
});

/**
 * Account deletion confirmation
 */
export const deleteAccountSchema = z.object({
  confirm: z.literal('DELETE'),
});

/**
 * Full self-hosted factory reset confirmation
 */
export const factoryResetSchema = z.object({
  confirm: z.literal('DELETE EVERYTHING'),
});

/**
 * Script regeneration with optional user feedback
 */
export const regenerateWithFeedbackSchema = z
  .object({
    originalScript: z
      .object({ id: z.string().min(1).max(100), version: z.number().int().positive() })
      .strict()
      .optional(),
    feedback: z.string().max(5000).optional(),
    turnComments: z
      .record(z.coerce.number().int().min(0), z.string().max(2000))
      .refine(
        (comments) => Object.keys(comments).length <= 50,
        'At most 50 turn comments are allowed'
      )
      .optional(),
    highlights: z
      .array(
        z.object({
          turnIndex: z.number().int().min(0),
          text: z.string().max(500),
          note: z.string().max(2000),
        })
      )
      .max(50)
      .optional(),
    sourceUrls: z.array(z.string().url()).max(5).optional(),
  })
  .strict()
  .refine(
    (feedback) =>
      !(Object.keys(feedback.turnComments ?? {}).length || feedback.highlights?.length) ||
      Boolean(feedback.originalScript),
    'Annotations require the original script revision'
  )
  .refine(
    (feedback) => JSON.stringify(feedback).length <= 20000,
    'Feedback exceeds 20000 characters'
  )
  .optional();

/**
 * AI-generated script validation — applied after JSON parse in script-generator
 */
export const generatedScriptSchema = z.object({
  turns: z
    .array(
      z.object({
        speaker: z.string().min(1).max(50),
        text: z.string().min(1),
        direction: z.string().optional(),
      })
    )
    .min(1),
  soundCues: z
    .array(
      z.object({
        type: z.enum([
          'intro',
          'transition',
          'outro',
          'ambient',
          'laugh_track',
          'music_sting',
          'applause',
          'comedic_hit',
          'rim_shot',
        ]),
        prompt: z.string().min(1),
        durationSeconds: z.number().positive(),
        insertAfterTurn: z.number().int(),
        volume: z.number().min(0).max(1).optional(),
        fadeOutMs: z.number().int().min(0).max(10000).optional(),
      })
    )
    .catch([]),
  references: z.preprocess(
    (val) => {
      if (!Array.isArray(val)) return [];
      const itemSchema = z.object({
        number: z.number().int().positive(),
        title: z.string().min(1),
        authors: z.union([z.array(z.string()), z.string()]),
        year: z.number().nullish(),
        url: z.string().nullish(),
        type: z.enum(['WEB', 'PAPER', 'BOOK', 'ARTICLE', 'VIDEO', 'REPORT']),
        publisher: z.string().nullish(),
        doi: z.string().nullish(),
      });
      // Filter invalid items individually instead of dropping the entire array
      return val.filter((item) => itemSchema.safeParse(item).success);
    },
    z.array(
      z.object({
        number: z.number().int().positive(),
        title: z.string().min(1),
        authors: z.union([z.array(z.string()), z.string()]),
        year: z.number().nullish(),
        url: z.string().nullish(),
        type: z.enum(['WEB', 'PAPER', 'BOOK', 'ARTICLE', 'VIDEO', 'REPORT']),
        publisher: z.string().nullish(),
        doi: z.string().nullish(),
      })
    )
  ),
  places: z
    .array(
      z.object({
        name: z.string().min(1),
        modernName: z.string().nullish(),
        coordinates: z.tuple([z.number(), z.number()]).nullish(),
        yearHint: z.number().int().nullish(),
        significance: z.string().nullish(),
      })
    )
    .catch([]),
  vocabulary: z
    .array(
      z.object({
        number: z.number().int().positive(),
        word: z.string().min(1),
        translation: z.string().min(1),
        partOfSpeech: z.string().nullish(),
        pronunciation: z.string().nullish(),
        exampleSentence: z.string().nullish(),
        difficulty: z.string().nullish(),
      })
    )
    .catch([]),
});

// Sourced classes: build the next class from a real link, an interest topic, or strictly course notes.
export const sourcedClassSchema = z
  .object({
    sourceUrl: z.string().url().max(2048).optional(),
    topic: z.string().trim().min(1).max(200).optional(),
    courseNotesOnly: z.boolean().optional(),
    subscriptionReservePercent: z.number().int().min(1).max(99).optional(),
    reviewMode: preparationReviewModeSchema.optional(),
    reviewEffort: preparationReviewEffortSchema.optional(),
    resumeOperationId: z.uuid().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.courseNotesOnly && (value.sourceUrl || value.topic))
      ctx.addIssue({
        code: 'custom',
        message: 'Choose either course notes, a link, or a topic.',
      });
  });

// Device pairing ("scan to connect")
export const pairDeviceSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  reachUrl: z.string().url().max(2048).optional(),
});

export const redeemPairingSchema = z.object({
  token: z.string().min(10).max(256),
});

// Owner-set shared infrastructure location. Secrets use owned credential records.
// Empty strings are normalized to null in setSiteConfig.
const infraField = z.string().trim().max(512).nullable().optional();

const serverInfraSchema = z.object({
  aiProvider: infraField,
  aiModel: infraField,
  aiBaseUrl: infraField,
  liveModel: infraField,
  sttProvider: infraField,
  sttBaseUrl: infraField,
  sttModel: infraField,
  ttsProvider: infraField,
  ttsBaseUrl: infraField,
  ttsVoices: infraField,
  storageProvider: infraField,
  localStorageRoot: infraField,
  objectStorageEndpoint: infraField,
  objectStorageBucket: infraField,
  objectStorageRegion: infraField,
  objectStoragePublicUrl: infraField,
});

export const siteConfigUpdateSchema = serverInfraSchema;

const localSpeechId = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]*$/);
export const localSpeechSettingsSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('local'),
      endpoint: z.string().trim().min(1).max(512),
      model: localSpeechId,
      voices: z
        .array(localSpeechId)
        .min(2)
        .max(8)
        .refine((voices) => new Set(voices).size === voices.length, 'Choose distinct voice IDs')
        .refine((voices) => voices.join(',').length <= 512, 'Voice IDs are too long'),
    })
    .strict(),
  z.object({ mode: z.literal('configured') }).strict(),
  z.object({ mode: z.literal('disabled') }).strict(),
  z
    .object({
      mode: z.literal('check-credits'),
      expectedProvider: z.string().trim().min(1).max(64),
    })
    .strict(),
]);

// Unified onboarding-wizard save. Per-user fields persist on every self-hosted
// save; `infra` persists only when the caller is the owner (enforced server-side).
// BYOK keys are NOT here — they flow through the validated /api/v1/settings/* routes.
const langCode2 = z.string().trim().toLowerCase().length(2);
const cefrLevel = z.enum(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);

export const onboardingSaveSchema = z.object({
  credentials: credentialSelectionEnvelopeSchema,
  placementAnalysis: placementConfirmRequestSchema.optional(),
  course: z.object({
    native: langCode2,
    target: langCode2,
    level: cefrLevel.optional(),
    vocabularySupport: vocabularySupportSchema.nullable().optional(),
  }),
  note: z.string().trim().max(4000).optional(),
  materialIds: z.array(z.uuid()).max(30).optional(),
  preferred: z
    .object({
      language: z.string().trim().max(40).optional(),
      aiProvider: z.string().trim().max(64).optional(),
      aiModel: z.string().trim().max(128).optional(),
      ttsProvider: z.string().trim().max(64).optional(),
      ttsModel: z.string().trim().max(128).optional(),
      sttProvider: z.string().trim().max(64).optional(),
      sttModel: z.string().trim().max(128).optional(),
    })
    .optional(),
  infra: serverInfraSchema.optional(),
  storageCredential: z
    .object({
      provider: z.enum(['r2', 's3']),
      accessKeyId: z.string().trim().min(1).max(512),
      secretAccessKey: z.string().trim().min(1).max(2048),
    })
    .strict()
    .optional(),
});

// POST /api/v1/live-translate/token — mint an ephemeral Gemini Live token for a course.
export const liveTranslateTokenSchema = z.object({
  courseId: z.string().min(1),
  direction: z.enum(['native_to_target', 'target_to_native']),
});

// POST /api/v1/live-translate/session — persist a finished session's transcript so its
// new target-language vocabulary can be fed into the course memory graph.
export const liveTranslateSessionSchema = z.object({
  courseId: z.string().min(1),
  transcript: z.string().max(20000),
});

// POST /api/v1/exams — start a mock exam for a course (optional level override).
export const examStartSchema = z.object({
  courseId: z.string().min(1),
  level: z.enum(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']).optional(),
});

// POST /api/v1/exams/[examId]/submit — submit MC answers and score the exam.
export const examSubmitSchema = z.object({
  answers: z
    .array(z.object({ questionId: z.string().min(1), selectedIndex: z.number().int().min(0) }))
    .max(200),
});

// PATCH /api/v1/courses/[courseId]/pedagogy — switch the course's teaching approach.
export const coursePedagogySchema = z.object({
  pedagogy: z.enum(['BALANCED', 'IMMERSION', 'GRAMMAR', 'COMMUNICATION', 'INTENSIVE']),
});
