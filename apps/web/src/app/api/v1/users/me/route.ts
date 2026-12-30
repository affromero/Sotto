import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { authenticateRequest } from '@/lib/api-keys';
import { prisma, prismaUnfiltered } from '@/lib/prisma';
import { customTagSchema, deleteAccountSchema } from '@/lib/validations';
import { generateTagSlug } from '@/lib/slugify';
import { logger } from '@/lib/logger';
import { getProviderForModel, isValidModelId } from '@/lib/providers/ai-registry';
import { getAutoModelConfig } from '@/lib/auto-model-config';
import {
  getConfiguredTtsProviderId,
  selectTtsProviderId,
  isSpeechDisabled,
} from '@/lib/providers/tts';
import { getProviderMeta, isValidProviderId } from '@/lib/providers/tts-registry';
import { assertProviderActivated } from '@/lib/providers/shared/runtime-activation';
import { captureSottoExecutionCredential } from '@/lib/sidedoor/credentials/runtime/credential-execution';
import { getSiteConfig } from '@/lib/site-config';
import { getSttProviderMeta, isValidSttProviderId } from '@/lib/providers/stt-registry';
import { getServerInfra } from '@/lib/server-config';
import { supportsLanguage } from '@/lib/tts-language-support';
import { supportsSttLanguage } from '@/lib/providers/stt-registry';
import { errorResponse } from '@/lib/api-response';
import { THEME_PREFS_COOKIE, serializeThemePrefs, themePrefsFromUser } from '@/lib/theme-prefs';
import { z } from 'zod';
import { deleteOwnSottoProfile } from '@/lib/sidedoor/access/deletion/profile-deletion';
import { PrerequisiteDeletionConflict } from '@/lib/classes/help/prerequisite-deletion';
import { SpeakingDeletionConflict } from '@/lib/sidedoor/jobs/stitch/speaking-grading-deletion';
import { AssessmentFenceConflict } from '@/lib/learning/classes/lifecycle/assessment-fence';
import { accessOperation } from '@/lib/sidedoor/access/core/http';
import { ACTIVE_PROFILE_COOKIE } from '@/lib/profiles/profile-cookie';
import { SHARED_SESSION_COOKIE } from '@/lib/sidedoor/access/core/session-identity';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { sottoStateWriteTransaction } from '@/lib/sidedoor/access/state/write-transaction';
import { retirePreviousProfileAvatar } from '@/lib/sidedoor/access/core/profiles';
import { ManagedAvatarUrlError, requireExternalAvatarUrl } from '@/lib/sidedoor/access/avatar/url';
import type { Prisma } from '@/generated/prisma/client';
import { requireOriginalSottoAdmission } from '@/lib/sidedoor/access/core/request-identity';
import { isAccessError } from 'thesidedoor-core/access';
import { accessErrorStatus, readAccessJson } from 'thesidedoor-core/access/http';

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

class SpeechPreferenceConflictError extends Error {}

const updateUserSchema = z
  .object({
    name: z
      .string()
      .transform((val) => val.trim())
      .pipe(z.string().min(1).max(100))
      .optional(),
    image: z
      .string()
      .refine(
        (v) => /^https?:\/\//.test(v) || /^\/avatars\/[a-z]+\.png$/.test(v),
        'Image must be a URL or a preset avatar'
      )
      .optional(),
    voicePreferences: z
      .array(
        z.object({
          speaker: z.string().min(1).max(50),
          voiceId: z.string().min(1),
        })
      )
      .optional(),
    preferredLanguage: z.string().max(5).nullable().optional(),
    preferredAiModel: z.string().nullable().optional(),
    ttsProviderChange: z
      .strictObject({
        provider: z.string().min(1).max(64),
        expectedProvider: z.string().min(1).max(64).nullable(),
      })
      .optional(),
    preferredTtsModel: z.string().trim().min(1).max(120).nullable().optional(),
    preferredSttModel: z.string().nullable().optional(),
    emailNotifications: z.boolean().optional(),
    pushNotifications: z.boolean().optional(),
    showAgentUsageStatus: z.boolean().optional(),
    interests: z.array(z.string()).max(20).optional(),
    customTags: z.array(customTagSchema).max(10).optional(),
    // Per-profile appearance (persisted by the ThemeProvider for the active profile)
    themeMode: z.enum(['system', 'light', 'dark']).optional(),
    themePalette: z.enum(['aula', 'paper']).optional(),
    themeAccent: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullable()
      .optional(),
    reducedMotion: z.boolean().optional(),
  })
  .strict();

export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult) {
      return errorResponse('Unauthorized', 401);
    }

    if (request.headers.has('x-sotto-expected-profile-id'))
      await sottoTransaction(prismaUnfiltered, (database) =>
        requireOriginalSottoAdmission(database, request, authResult)
      );

    const user = await prisma.user.findUnique({
      where: { id: authResult.userId },
      include: {
        voicePreferences: { select: { speaker: true, voiceId: true, sortOrder: true } },
      },
    });

    if (!user) {
      return errorResponse('User not found', 404);
    }

    const episodeCount = await prisma.episode.count({
      where: { userId: authResult.userId },
    });

    return NextResponse.json({
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      role: user.role,
      episodeCount,
      createdAt: user.createdAt.toISOString(),
      voicePreferences: user.voicePreferences,
      preferredLanguage: user.preferredLanguage,
      preferredAiModel: user.preferredAiModel,
      preferredTtsProvider: user.preferredTtsProvider,
      preferredTtsModel: user.preferredTtsModel,
      preferredSttModel: user.preferredSttModel,
      showAgentUsageStatus: user.showAgentUsageStatus,
    });
  } catch (error: unknown) {
    if (isAccessError(error)) return errorResponse(error.code, accessErrorStatus(error));
    logger.error('Failed to fetch user', {
      error: error instanceof Error ? error.message : String(error),
    });
    return errorResponse('Failed to fetch user', 500);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();
    const validation = updateUserSchema.safeParse(body);

    if (!validation.success) {
      return errorResponse(validation.error.issues[0].message, 400);
    }

    const {
      interests,
      customTags,
      voicePreferences,
      preferredAiModel,
      ttsProviderChange,
      preferredTtsModel,
      preferredSttModel,
      ...data
    } = validation.data;

    // Validate preferredAiModel against registry or dynamic CLI model id support.
    if (preferredAiModel) {
      if (!isValidModelId(preferredAiModel)) {
        return errorResponse(
          `Unknown AI model: "${preferredAiModel}". Check /api/ai-models for available models.`,
          400
        );
      }
    }

    // Derive preferredAiProvider from preferredAiModel
    if (preferredAiModel !== undefined) {
      (data as Record<string, unknown>).preferredAiModel = preferredAiModel;
      (data as Record<string, unknown>).preferredAiProvider = preferredAiModel
        ? (getProviderForModel(preferredAiModel) ?? null)
        : null;
    }

    let validatedTtsProvider: string | null | undefined;
    const nextProvider = ttsProviderChange?.provider;
    if (
      nextProvider !== undefined &&
      (!isValidProviderId(nextProvider) ||
        nextProvider === 'local' ||
        nextProvider === 'kokoro' ||
        !getProviderMeta(nextProvider).auth.fields.length ||
        preferredTtsModel === undefined)
    )
      return errorResponse('Choose a cloud speech provider and its model together.', 400);

    if (preferredTtsModel !== undefined || preferredSttModel !== undefined) {
      const [autoConfig, infra, currentUser, course] = await Promise.all([
        getAutoModelConfig(),
        getServerInfra(),
        prisma.user.findUnique({
          where: { id: authResult.userId },
          select: { preferredLanguage: true, preferredTtsProvider: true },
        }),
        prisma.course.findFirst({
          where: { userId: authResult.userId },
          orderBy: { updatedAt: 'desc' },
          select: { targetLang: true },
        }),
      ]);
      const language =
        course?.targetLang ??
        validation.data.preferredLanguage ??
        currentUser?.preferredLanguage ??
        null;
      if (preferredTtsModel !== undefined)
        validatedTtsProvider = currentUser?.preferredTtsProvider ?? null;

      if (preferredTtsModel || nextProvider) {
        if (isSpeechDisabled(currentUser))
          return errorResponse('Enable speech before choosing a speech model.', 400);
        const provider =
          nextProvider && isValidProviderId(nextProvider)
            ? nextProvider
            : (selectTtsProviderId(
                currentUser?.preferredTtsProvider,
                getConfiguredTtsProviderId()
              ) ?? autoConfig.model.ttsProvider);
        const meta = getProviderMeta(provider);
        const selectedModel = preferredTtsModel ?? meta.defaultModel;
        if (provider !== 'local' && !meta.models.some((model) => model.id === selectedModel)) {
          return errorResponse(
            `TTS model "${selectedModel}" is not available on provider "${provider}".`,
            400
          );
        }
        if (
          provider !== 'local' &&
          language &&
          !supportsLanguage(provider, selectedModel, language)
        ) {
          return errorResponse(
            `TTS model "${selectedModel}" does not support language "${language}".`,
            400
          );
        }
      }

      if (preferredSttModel) {
        const configuredSttProvider = infra.sttProvider ?? '';
        const provider = isValidSttProviderId(configuredSttProvider)
          ? configuredSttProvider
          : autoConfig.model.sttProvider;
        const meta = getSttProviderMeta(provider);
        if (!meta.models.some((model) => model.id === preferredSttModel)) {
          return errorResponse(
            `STT model "${preferredSttModel}" is not available on provider "${provider}".`,
            400
          );
        }
        if (language && !supportsSttLanguage(provider, preferredSttModel, language)) {
          return errorResponse(
            `STT model "${preferredSttModel}" does not support language "${language}".`,
            400
          );
        }
      }

      if (preferredTtsModel !== undefined)
        (data as Record<string, unknown>).preferredTtsModel = preferredTtsModel;
      if (preferredSttModel !== undefined)
        (data as Record<string, unknown>).preferredSttModel = preferredSttModel;
    }

    const avatarOperationId = randomUUID();
    const update = async (tx: Prisma.TransactionClient) => {
      if (data.image !== undefined) {
        await requireOriginalSottoAdmission(tx, request, authResult);
        const previous = await tx.user.findUniqueOrThrow({
          where: { id: authResult.userId },
          select: { image: true },
        });
        if (previous.image !== data.image) await requireExternalAvatarUrl(tx, data.image);
        await retirePreviousProfileAvatar(tx, authResult.userId, data.image, avatarOperationId);
      }
      if (validatedTtsProvider !== undefined) {
        const current = await tx.user.findUnique({
          where: { id: authResult.userId },
          select: { preferredTtsProvider: true },
        });
        if (!current || (current.preferredTtsProvider ?? null) !== validatedTtsProvider)
          throw new SpeechPreferenceConflictError('Speech selection changed. Reload Settings.');
      }
      if (ttsProviderChange) {
        const config = await getSiteConfig({ database: tx });
        const configured =
          config.ttsProvider && isValidProviderId(config.ttsProvider) ? config.ttsProvider : null;
        if (
          selectTtsProviderId(validatedTtsProvider, configured) !==
          ttsProviderChange.expectedProvider
        )
          throw new SpeechPreferenceConflictError('Speech selection changed. Reload Settings.');
        assertProviderActivated(ttsProviderChange.provider);
        const selected = await captureSottoExecutionCredential(
          tx,
          async (database) => {
            await requireOriginalSottoAdmission(database, request, authResult);
            return { userId: authResult.userId };
          },
          'tts',
          ttsProviderChange.provider,
          true,
          request.signal
        );
        if (!selected)
          throw new SpeechPreferenceConflictError(
            'The selected speech key is unavailable. Reload Settings.'
          );
      }
      const user = await tx.user.update({
        where: { id: authResult.userId },
        data: ttsProviderChange
          ? { ...data, preferredTtsProvider: ttsProviderChange.provider }
          : data,
        include: {
          voicePreferences: { select: { speaker: true, voiceId: true, sortOrder: true } },
        },
      });

      // Update voice preferences if provided
      if (voicePreferences !== undefined) {
        await tx.userVoicePreference.deleteMany({ where: { userId: authResult.userId } });
        if (voicePreferences.length > 0) {
          await tx.userVoicePreference.createMany({
            data: voicePreferences.map((vp, i) => ({
              userId: authResult.userId,
              speaker: vp.speaker,
              voiceId: vp.voiceId,
              sortOrder: i,
            })),
          });
        }
      }

      // Update interests if provided
      if (interests !== undefined) {
        // Upsert custom tags and collect their IDs
        const customTagIds: string[] = [];
        if (customTags && customTags.length > 0) {
          const parentSlugs = [...new Set(customTags.map((ct) => ct.parentSlug))];
          const parents = await tx.tag.findMany({
            where: { slug: { in: parentSlugs }, parentId: null },
            select: { id: true, slug: true },
          });
          const parentMap = new Map(parents.map((p) => [p.slug, p.id]));

          for (const ct of customTags) {
            const parentId = parentMap.get(ct.parentSlug);
            if (!parentId) {
              throw new Error(`Unknown parent category: ${ct.parentSlug}`);
            }
            const slug = generateTagSlug(ct.name);
            if (!slug) {
              throw new Error(`Invalid custom interest name: ${ct.name}`);
            }
            const tag = await tx.tag.upsert({
              where: { slug },
              create: { name: ct.name, slug, parentId },
              update: {},
            });
            customTagIds.push(tag.id);
          }
        }

        const allTagIds = [...new Set([...interests, ...customTagIds])];

        // Enforce combined limit of 20
        if (allTagIds.length > 20) {
          throw new Error('Maximum 20 interests allowed (predefined + custom combined)');
        }

        // Verify all predefined tag IDs exist and are sub-tags (have a parentId)
        if (interests.length > 0) {
          const existingTags = await tx.tag.findMany({
            where: { id: { in: interests } },
            select: { id: true, parentId: true },
          });
          if (existingTags.length !== interests.length) {
            throw new Error('One or more tag IDs are invalid');
          }
          const topLevelTags = existingTags.filter((t) => !t.parentId);
          if (topLevelTags.length > 0) {
            throw new Error('Only sub-interest tags can be selected, not top-level categories');
          }
        }

        // Delete existing manual interests
        await tx.userInterest.deleteMany({
          where: { userId: authResult.userId, source: { in: ['onboarding', 'manual'] } },
        });

        // Create new interests
        if (allTagIds.length > 0) {
          await tx.userInterest.createMany({
            data: allTagIds.map((tagId) => ({
              userId: authResult.userId,
              tagId,
              source: 'manual',
              weight: 1.0,
            })),
          });
        }
      }

      return user;
    };
    const updatedUser =
      data.image === undefined
        ? await sottoTransaction(prismaUnfiltered, update)
        : await sottoStateWriteTransaction(prismaUnfiltered, update, request.signal);

    const response = NextResponse.json({
      id: updatedUser.id,
      name: updatedUser.name,
      email: updatedUser.email,
      image: updatedUser.image,
      createdAt: updatedUser.createdAt.toISOString(),
      voicePreferences: updatedUser.voicePreferences,
      preferredLanguage: updatedUser.preferredLanguage,
      preferredAiModel: updatedUser.preferredAiModel,
      preferredTtsProvider: updatedUser.preferredTtsProvider,
      preferredTtsModel: updatedUser.preferredTtsModel,
      preferredSttModel: updatedUser.preferredSttModel,
      showAgentUsageStatus: updatedUser.showAgentUsageStatus,
    });

    // Keep the active profile's appearance cookie in sync so the next load applies
    // it flash-free (the cookie is the only client-readable source the init script
    // sees; it never holds secrets).
    response.cookies.set(THEME_PREFS_COOKIE, serializeThemePrefs(themePrefsFromUser(updatedUser)), {
      sameSite: 'lax',
      path: '/',
      maxAge: ONE_YEAR_SECONDS,
      secure: process.env.NODE_ENV === 'production',
    });
    return response;
  } catch (error: unknown) {
    if (error instanceof SpeechPreferenceConflictError) return errorResponse(error.message, 409);
    if (error instanceof ManagedAvatarUrlError) return errorResponse(error.message, 400);
    if (isAccessError(error)) return errorResponse(error.code, accessErrorStatus(error));
    logger.error('Failed to update user', {
      error: error instanceof Error ? error.message : String(error),
    });
    return errorResponse('Failed to update user', 500);
  }
}

export async function DELETE(request: NextRequest) {
  return accessOperation(request, !request.headers.has('authorization'), async () => {
    const authResult = await authenticateRequest(request);
    if (!authResult) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await readAccessJson(request);
    const validation = deleteAccountSchema.safeParse(body);
    if (!validation.success) {
      return errorResponse('You must send { "confirm": "DELETE" } to delete your account', 400);
    }

    const cleanup = await deleteOwnSottoProfile(prismaUnfiltered, request, authResult).catch(
      (error: unknown) => {
        if (error instanceof PrerequisiteDeletionConflict) return 'prerequisite' as const;
        if (error instanceof SpeakingDeletionConflict) return 'speaking' as const;
        if (error instanceof AssessmentFenceConflict) return 'assessment' as const;
        throw error;
      }
    );
    if (cleanup === 'prerequisite')
      return errorResponse(
        'Prerequisite work is active or requires recovery before deletion.',
        409
      );
    if (cleanup === 'speaking')
      return errorResponse('Speaking work is active or requires recovery before deletion.', 409);
    if (cleanup === 'assessment')
      return errorResponse('An assessment request is already active or needs recovery.', 409);
    if (!cleanup) return errorResponse('User not found', 404);
    const response = NextResponse.json(
      { success: true, cleanup: { id: cleanup.id, phase: cleanup.phase } },
      { status: cleanup.phase === 'complete' ? 200 : 202 }
    );
    response.cookies.delete(ACTIVE_PROFILE_COOKIE);
    response.cookies.delete(THEME_PREFS_COOKIE);
    response.cookies.delete(SHARED_SESSION_COOKIE);
    return response;
  });
}
