import { z } from 'zod';
import { structuredOutputInstructions } from '../../providers/ai-registry';
import { buildListeningAudit, type NormalizedListeningTurn } from './listening-audit/projection';
import { teachingReviewCandidate } from './teaching-source/request-candidate';
import { isDeepStrictEqual } from 'node:util';
import type { CapturedLearningAi } from '../../learning-ai';
import type { AIProvider } from '../../providers/ai';
import { requestTeachingReview, type TeachingLessonContext } from './teaching-source/request';
import { genericTeachingReviewVariables } from './teaching-source/prompt-fragments';
import { corroborateTeachingAdjudicator } from './teaching-source/novel-findings';
import {
  SectionQualityError,
  authenticReadingPassageReview,
  authenticListeningPassageReview,
  type SectionReviewFeedback,
} from '../section-quality';
import { logger } from '../../logger';
import {
  classIntroExampleMeaningPolicy,
  classIntroFieldRolePolicy,
  classIntroGrammarRulePolicy,
  classLanguagePolicy,
  classListeningTranscriptPolicy,
  classSpeakingMeaningPolicy,
  isImmersionLevel,
} from '../class-language-policy';
import { learningCredentialFingerprint } from '../preparation-selection';
import { isInitialA1ExerciseReview } from '../lesson/prerequisite-review-context';
import {
  captureTeachingFailure,
  introTeachingQualityVerdictSchema,
  teachingFailureSchema,
  teachingQualityVerdictSchema as verdictSchema,
  teachingQualityAggregateVerdictSchema,
  MAX_TEACHING_REVIEW_ITEMS,
  type TeachingFailure,
} from './teaching-failure';
import {
  ReviewerProtocolError,
  parseTeachingCriticResponse,
  parseTeachingAdjudicatorResponse,
  type TeachingCritic as IntroCritic,
  type TeachingFinding as IntroFinding,
  type TeachingAdjudicator as IntroAdjudicator,
  type TeachingReviewPacket as IntroReviewPacket,
} from './teaching-review-protocol';
import {
  aggregateIntroFeedback,
  buildIntroAuditItems,
  introAuditAddressKey,
  introAuditEvidence,
  introReviewContext,
  type IntroAuditAddress,
  type IntroAuditItem,
} from './teaching-source/intro-audit';
export { classIntroAuditAddressCount, type IntroAuditAddress } from './teaching-source/intro-audit';
export { ReviewerProtocolError } from './teaching-review-protocol';
import {
  captureReviewerProtocolEvidence,
  retainReviewerProtocolEvidence,
} from './private-protocol-evidence';
import {
  buildTeachingCriticJsonSchema,
  buildTeachingAdjudicatorJsonSchema,
  buildTeachingSourceParts,
} from './teaching-source/protocol';
export {
  buildTeachingCriticJsonSchema,
  buildTeachingAdjudicatorJsonSchema,
} from './teaching-source/protocol';
/** A complete, protocol-valid review that rejects the learner-visible content. */
export class TeachingQualityRejectionError extends SectionQualityError {
  readonly issues: readonly string[];
  declare readonly feedback: ReadonlyArray<{ index: number; feedback: readonly string[] }>;
  declare readonly teachingFailure?: TeachingFailure;

  constructor(
    issues: readonly string[] = [],
    feedback: ReadonlyArray<{ index: number; feedback: readonly string[] }> = [],
    teachingFailure?: TeachingFailure
  ) {
    super();
    this.name = 'TeachingQualityRejectionError';
    this.issues = issues;
    Object.defineProperties(this, {
      feedback: { value: feedback, enumerable: false },
      teachingFailure: { value: teachingFailure, enumerable: false },
    });
  }
}

type PriorIntroReview = {
  ai: CapturedLearningAi;
  selection: {
    provider: string;
    model: string;
    endpoint: string | undefined;
    isolatedImage: string | undefined;
    userId: string;
    signal: AbortSignal | undefined;
    signalAborted: boolean;
    apiKey: string | undefined;
    credentialFingerprint: string | null;
    authorize: CapturedLearningAi['execution']['authorize'];
    onCleanupError: CapturedLearningAi['execution']['onCleanupError'];
    learningSelection: CapturedLearningAi['execution']['learningSelection'];
    initialA1Class: boolean | undefined;
    providerRequest: CapturedLearningAi['execution']['providerRequest'];
    isolatedWorkspace: { directory: string; markCleanupUnconfirmed: () => void } | undefined;
    registerAudioEpisode: CapturedLearningAi['execution']['registerAudioEpisode'];
  };
  provider: AIProvider;
  userId: string;
  context: string;
  candidate: string;
  failure: TeachingFailure;
  failureEvidence: string;
  issuesEvidence: string;
  feedbackEvidence: string;
  introContext: Record<string, unknown>;
  items: readonly IntroAuditItem[];
  verdict: z.infer<typeof introTeachingQualityVerdictSchema>;
  reviewPackets: readonly IntroReviewPacket[];
  consumed: boolean;
};

const priorIntroReviews = new WeakMap<TeachingQualityRejectionError, PriorIntroReview>();
const supportedReadingPassageFailures = new WeakSet<TeachingQualityRejectionError>();
const readingPassageTextFailures = new WeakSet<TeachingQualityRejectionError>();

export function hasSupportedReadingPassageFailure(error: TeachingQualityRejectionError) {
  return supportedReadingPassageFailures.has(error);
}
export function hasReadingPassageTextFailure(error: TeachingQualityRejectionError) {
  return supportedReadingPassageFailures.has(error) || readingPassageTextFailures.has(error);
}
const issuedTeachingFailures = new WeakMap<
  TeachingQualityRejectionError,
  {
    kind: TeachingFailure['kind'];
    items: string;
    failure: string;
    issues: string;
    feedback: string;
    listeningCandidate?: readonly unknown[];
  }
>();

/** Only an unchanged actual review can authorize the caller's bounded replacement. */
export function authenticTeachingFailure(
  rejection: TeachingQualityRejectionError,
  kind: TeachingFailure['kind'],
  items: readonly unknown[]
): TeachingFailure | undefined {
  const issued = issuedTeachingFailures.get(rejection);
  if (
    !issued ||
    issued.kind !== kind ||
    issued.items !== JSON.stringify(items) ||
    issued.failure !== JSON.stringify(rejection.teachingFailure) ||
    issued.issues !== JSON.stringify(rejection.issues) ||
    issued.feedback !== JSON.stringify(rejection.feedback)
  )
    return undefined;
  return teachingFailureSchema.parse(JSON.parse(issued.failure));
}

/** Live repair authority is independent of the persisted diagnostic byte limit. */
export function authenticListeningTeachingReview(
  rejection: TeachingQualityRejectionError,
  items: readonly unknown[]
) {
  const failure = authenticTeachingFailure(rejection, 'listening', items);
  const candidate = issuedTeachingFailures.get(rejection)?.listeningCandidate;
  if (!failure || !candidate) return undefined;
  return { failure, candidate: structuredClone(candidate) };
}

export function authenticIntroTeachingFailure(
  rejection: TeachingQualityRejectionError
): TeachingFailure | undefined {
  const prior = priorIntroReviews.get(rejection);
  if (!prior) return undefined;
  return teachingFailureSchema.parse(JSON.parse(prior.failureEvidence));
}

export function getIntroRepairPlan(rejection: TeachingQualityRejectionError): {
  rejectedAddresses: readonly IntroAuditAddress[];
  rejectedFields: readonly string[];
  preserveVisuals: boolean;
  rejectionEvidence: ReadonlyArray<{
    address: IntroAuditAddress;
    findings: readonly IntroFinding[];
  }>;
} {
  const prior = priorIntroReviews.get(rejection);
  if (!prior || prior.consumed || !priorReceiptIsIntact(prior, rejection))
    throw new ReviewerProtocolError(authenticIntroTeachingFailure(rejection));

  const rejectedFields = new Set<string>();
  const rejectedAddresses: IntroAuditAddress[] = [];
  const rejectionEvidence: Array<{ address: IntroAuditAddress; findings: IntroFinding[] }> = [];
  let preserveVisuals = false;
  for (const item of prior.verdict.items) {
    const auditItem = prior.items[item.index];
    if (!auditItem) throw new ReviewerProtocolError(authenticIntroTeachingFailure(rejection));
    if (!item.acceptable || item.issues.length > 0) {
      rejectedAddresses.push({ ...auditItem.address });
      rejectedFields.add(auditItem.address.field);
      const packet = prior.reviewPackets.find(({ offset, adjudicator }) =>
        adjudicator.items.some(({ index }) => offset + index === item.index)
      );
      const adjudicated = packet?.adjudicator.items.find(
        ({ index }) => packet.offset + index === item.index
      );
      if (!adjudicated || adjudicated.acceptable || adjudicated.findings.length === 0)
        throw new ReviewerProtocolError(authenticIntroTeachingFailure(rejection));
      rejectionEvidence.push({ address: { ...auditItem.address }, findings: adjudicated.findings });
    } else if (auditItem.address.field === 'visuals') {
      preserveVisuals = true;
    }
  }
  if (rejectedFields.size === 0)
    throw new ReviewerProtocolError(authenticIntroTeachingFailure(rejection));
  return {
    rejectedAddresses,
    rejectedFields: [...rejectedFields],
    preserveVisuals,
    rejectionEvidence: structuredClone(rejectionEvidence),
  };
}

export { requestTeachingReview } from './teaching-source/request';

function parseIntroCritic(content: string, items: readonly IntroAuditItem[]): IntroCritic {
  return parseTeachingCriticResponse(
    content,
    items.map(({ fields }) => fields)
  );
}

function parseIntroAdjudicator(
  content: string,
  items: readonly IntroAuditItem[],
  critic: IntroCritic
): IntroAdjudicator {
  return parseTeachingAdjudicatorResponse(
    content,
    items.map(({ fields }) => fields),
    critic
  );
}

/** Review exact learner-visible teaching content after independent question solving. */
export async function reviewTeachingContent(options: {
  ai: CapturedLearningAi;
  provider: AIProvider;
  userId: string;
  level: string;
  nativeLang: string;
  targetLang: string;
  lessonContext?: TeachingLessonContext;
  previousIntroRejection?: TeachingQualityRejectionError;
  readingPassageReview?: SectionReviewFeedback;
  listeningPassageReview?: SectionReviewFeedback;
  listeningSource?: string;
  listeningTurns?: readonly NormalizedListeningTurn[];
  sectionSkill?: 'GRAMMAR' | 'READING';
  exerciseMode?: 'vocabulary_recall';
  kind: 'intro' | 'teaching' | 'explanations' | 'writing' | 'listening' | 'speaking' | 'vocabulary';
  items: readonly unknown[];
}): Promise<void> {
  const initialExercise = isInitialA1ExerciseReview(
    options.level,
    options.ai.execution.initialA1Class,
    options.kind
  );
  const execution = options.ai.execution;
  const ai = options.ai;
  const provider = options.provider;
  const authority = initialExercise
    ? {
        provider: ai.provider,
        model: ai.model,
        endpoint: ai.endpoint,
        isolatedImage: ai.isolatedImage,
        apiKey: ai.apiKey,
        userId: execution.userId,
        authorize: execution.authorize,
        signal: execution.signal,
        providerRequest: execution.providerRequest,
        sourceDocuments: execution.sourceDocuments,
        onCleanupError: execution.onCleanupError,
        registerAudioEpisode: execution.registerAudioEpisode,
        workspaceDirectory: execution.isolatedWorkspace?.directory,
        markCleanupUnconfirmed: execution.isolatedWorkspace?.markCleanupUnconfirmed,
        credential: learningCredentialFingerprint(execution.credential),
        selection: JSON.stringify(execution.learningSelection),
        ttsModel: execution.ttsModel,
      }
    : undefined;
  const reviewScope = () =>
    JSON.stringify({
      userId: options.userId,
      level: options.level,
      nativeLang: options.nativeLang,
      targetLang: options.targetLang,
      kind: options.kind,
      lessonContext: options.lessonContext,
      items: options.items,
      readingPassageReview: options.readingPassageReview,
      listeningPassageReview: options.listeningPassageReview,
      listeningSource: options.listeningSource,
      listeningTurns: options.listeningTurns,
      sectionSkill: options.sectionSkill,
      exerciseMode: options.exerciseMode,
    });
  const originalScope = initialExercise ? reviewScope() : undefined;
  const requireUnchangedReview = () => {
    if (!initialExercise || !authority) return;
    if (
      options.ai !== ai ||
      options.provider !== provider ||
      options.ai.execution !== execution ||
      execution.initialA1Class !== true ||
      ai.provider !== authority.provider ||
      ai.model !== authority.model ||
      ai.endpoint !== authority.endpoint ||
      ai.isolatedImage !== authority.isolatedImage ||
      ai.apiKey !== authority.apiKey ||
      execution.userId !== authority.userId ||
      execution.authorize !== authority.authorize ||
      execution.signal !== authority.signal ||
      execution.providerRequest !== authority.providerRequest ||
      execution.sourceDocuments !== authority.sourceDocuments ||
      execution.onCleanupError !== authority.onCleanupError ||
      execution.registerAudioEpisode !== authority.registerAudioEpisode ||
      execution.isolatedWorkspace?.directory !== authority.workspaceDirectory ||
      execution.isolatedWorkspace?.markCleanupUnconfirmed !== authority.markCleanupUnconfirmed ||
      learningCredentialFingerprint(execution.credential) !== authority.credential ||
      JSON.stringify(execution.learningSelection) !== authority.selection ||
      execution.ttsModel !== authority.ttsModel ||
      reviewScope() !== originalScope
    )
      throw new ReviewerProtocolError();
  };
  if (
    options.exerciseMode !== undefined &&
    (options.exerciseMode !== 'vocabulary_recall' ||
      options.kind !== 'explanations' ||
      options.sectionSkill !== 'GRAMMAR')
  )
    throw new ReviewerProtocolError();
  if (
    options.kind === 'explanations' &&
    !['GRAMMAR', 'READING'].includes(options.sectionSkill ?? '')
  )
    throw new ReviewerProtocolError();
  const reading = options.kind === 'explanations' && options.sectionSkill === 'READING';
  if (
    ((options.listeningSource !== undefined || options.listeningTurns !== undefined) &&
      options.kind !== 'listening') ||
    (options.kind === 'listening' && !options.listeningTurns)
  )
    throw new ReviewerProtocolError();
  if (
    options.listeningPassageReview &&
    (options.kind !== 'listening' ||
      !authenticListeningPassageReview(options.listeningPassageReview, options.items))
  )
    throw new ReviewerProtocolError();
  const passageReview = options.readingPassageReview ?? options.listeningPassageReview;
  if (options.readingPassageReview) {
    if (!reading || !authenticReadingPassageReview(options.readingPassageReview, options.items))
      throw new ReviewerProtocolError();
    const passages = options.items.map((item) =>
      item && typeof item === 'object' && 'passageText' in item ? item.passageText : undefined
    );
    if (
      typeof passages[0] !== 'string' ||
      !passages[0].trim() ||
      passages.some((passage) => passage !== passages[0])
    )
      throw new ReviewerProtocolError();
  }
  if (options.previousIntroRejection && options.kind !== 'intro')
    throw new ReviewerProtocolError(authenticIntroTeachingFailure(options.previousIntroRejection));
  const introAudit =
    options.kind === 'intro'
      ? buildIntroAuditItems(options.items, isImmersionLevel(options.level))
      : undefined;
  const introItems = introAudit?.items;
  if (introItems && introItems.length > 10) throw new ReviewerProtocolError();
  const listeningAudit =
    options.kind === 'listening'
      ? buildListeningAudit(options.items, options.listeningTurns)
      : undefined;
  const allReviewedItems = introItems ?? listeningAudit?.items ?? options.items;
  if (
    allReviewedItems.length < 1 ||
    (!introItems && allReviewedItems.length > MAX_TEACHING_REVIEW_ITEMS)
  )
    throw new ReviewerProtocolError();
  if (introItems && options.previousIntroRejection)
    takePriorIntroReview(options, introItems, options.previousIntroRejection);
  const reviewedItems = allReviewedItems;
  const protocolEvidence: NonNullable<ReturnType<typeof captureReviewerProtocolEvidence>>[] = [];
  let correctionUsed = false;
  async function requestRole<T>(
    request: Parameters<typeof requestTeachingReview>[0],
    parse: (content: string, fixed: Parameters<typeof requestTeachingReview>[0]) => T,
    role: 'critic' | 'adjudicator' | 'corroborator',
    offset: number,
    capture?: (content: string, fixed: Parameters<typeof requestTeachingReview>[0]) => void
  ): Promise<T> {
    requireUnchangedReview();
    const fixed = {
      ...request,
      items: structuredClone(request.items),
      variables: structuredClone(request.variables),
      ...(request.lessonContext ? { lessonContext: structuredClone(request.lessonContext) } : {}),
      jsonSchema: structuredClone(request.jsonSchema),
      ...(request.introContext ? { introContext: structuredClone(request.introContext) } : {}),
      ...(request.criticisms ? { criticisms: structuredClone(request.criticisms) } : {}),
      ...(request.novelFindingProposals
        ? { novelFindingProposals: structuredClone(request.novelFindingProposals) }
        : {}),
      ...(request.readingPassageReview
        ? { readingPassageReview: structuredClone(request.readingPassageReview) }
        : {}),
      ...(request.listeningPassageReview
        ? { listeningPassageReview: structuredClone(request.listeningPassageReview) }
        : {}),
      ...(request.listeningTurns
        ? { listeningTurns: structuredClone(request.listeningTurns) }
        : {}),
      ...(request.criticAssignment
        ? { criticAssignment: structuredClone(request.criticAssignment) }
        : {}),
      sourceParts: (request.introContext
        ? (request.items as readonly IntroAuditItem[]).map((item) => item.fields)
        : request.items
      ).map(buildTeachingSourceParts),
    };
    const candidate = teachingReviewCandidate(fixed);
    for (;;) {
      // Provider admission, cancellation and cleanup errors are never protocol corrections.
      const content = await requestTeachingReview(fixed);
      requireUnchangedReview();
      try {
        const parsed = parse(content, fixed);
        capture?.(content, fixed);
        return parsed;
      } catch (error) {
        const evidence = captureReviewerProtocolEvidence(error, {
          kind: options.kind,
          role,
          offset,
          candidate,
          response: content,
        });
        if (!evidence) throw error;
        protocolEvidence.push(evidence);
        if (correctionUsed) throw error;
        correctionUsed = true;
        options.ai.execution.signal?.throwIfAborted();
        fixed.protocolCorrection = evidence;
      }
    }
  }
  try {
    const languageContext = {
      ...options,
      initialA1Class: options.ai.execution.initialA1Class,
    };
    let languagePolicy = classLanguagePolicy(languageContext);
    if (options.kind === 'vocabulary')
      languagePolicy = [
        `Vocabulary metadata has field-specific languages at every CEFR level: lemma and sourceForm are in the target language (${options.targetLang}), while gloss is a dictionary meaning in the native language (${options.nativeLang}).`,
        'The gloss may be a word or short dictionary phrase. Part-of-speech labels and question indices are structural metadata. Do not reject these metadata fields merely for using their required language or dictionary form.',
        `Apply the class language policy only to the embedded passage, questions, options and explanations, never to vocabulary metadata: ${languagePolicy}`,
      ].join(' ');
    else if (options.kind === 'listening')
      languagePolicy = classListeningTranscriptPolicy(languageContext);
    else if (options.kind === 'speaking')
      languagePolicy = classSpeakingMeaningPolicy(languageContext);
    else if (
      options.kind === 'writing' &&
      options.items.some(
        (item) =>
          item !== null &&
          typeof item === 'object' &&
          'taskType' in item &&
          item.taskType === 'translation'
      )
    )
      languagePolicy += ` For writing items explicitly marked taskType="translation", sourceText is intentionally in the learner's native language (${options.nativeLang}). The identical native-language source excerpt may also appear inside task. Other task directions and guidance follow the ordinary class policy, while the private modelAnswer is in the target language (${options.targetLang}). Do not reject this native-language source text under the general immersion rule. Judge whether the target answer faithfully preserves its actor, action, time, place, negation and modality, allowing valid idiomatic paraphrases. No correctionReason, starter, or answer-prefix ideas belong to this translation task.`;
    const reviewVariables = {
      LEVEL: options.level,
      NATIVE: options.nativeLang,
      TARGET: options.targetLang,
      KIND: options.kind,
      LANGUAGE_POLICY: languagePolicy,
      ...(options.kind === 'intro'
        ? {
            EXAMPLE_MEANING_POLICY: classIntroExampleMeaningPolicy(options),
            INTRO_FIELD_ROLE_POLICY: classIntroFieldRolePolicy(),
            GRAMMAR_RULE_POLICY: classIntroGrammarRulePolicy(),
          }
        : {}),
      TITLE: options.lessonContext?.title ?? '',
      OBJECTIVE: options.lessonContext?.objective ?? '',
      GRAMMAR_POINTS: options.lessonContext?.grammarPoints.join(', ') ?? '',
    };
    let parsed: z.infer<typeof verdictSchema> | z.infer<typeof introTeachingQualityVerdictSchema>;
    const genericPackets: IntroReviewPacket[] = [];
    if (introAudit) {
      const aggregate: z.infer<typeof introTeachingQualityVerdictSchema>['items'] = [];
      const reviewPackets: IntroReviewPacket[] = [];
      introAudit.reviewPackets = reviewPackets;
      for (let offset = 0; offset < reviewedItems.length; offset += 5) {
        const batch = introAudit.items.slice(offset, offset + 5);
        const fields = batch.map((item) => item.fields);
        const criticSchema = buildTeachingCriticJsonSchema(fields, true);
        const critic = await requestRole(
          {
            ...options,
            items: batch,
            introContext: introAudit.introContext,
            prompt: 'class/review-class-intro.md',
            jsonSchema: criticSchema,
            variables: {
              ...reviewVariables,
              INTRO_REVIEW_ROLE: 'critic',
              OUTPUT_SCHEMA_INSTRUCTIONS: structuredOutputInstructions(
                options.ai.provider,
                criticSchema.schema
              ),
            },
            maxTokens: 4096,
          },
          (content, fixed) => parseIntroCritic(content, fixed.items as readonly IntroAuditItem[]),
          'critic',
          offset
        );
        const adjudicatorSchema = buildTeachingAdjudicatorJsonSchema(fields, critic, true);
        let captured:
          { content: string; request: Parameters<typeof requestTeachingReview>[0] } | undefined;
        const originalAdjudicator = await requestRole(
          {
            ...options,
            items: batch,
            introContext: introAudit.introContext,
            criticisms: critic,
            prompt: 'class/review-class-intro.md',
            jsonSchema: adjudicatorSchema,
            variables: {
              ...reviewVariables,
              INTRO_REVIEW_ROLE: 'adjudicator',
              OUTPUT_SCHEMA_INSTRUCTIONS: structuredOutputInstructions(
                options.ai.provider,
                adjudicatorSchema.schema
              ),
            },
            maxTokens: 4096,
          },
          (content, fixed) =>
            parseIntroAdjudicator(
              content,
              fixed.items as readonly IntroAuditItem[],
              fixed.criticisms!
            ),
          'adjudicator',
          offset,
          (content, request) => {
            captured = { content, request };
          }
        );
        if (!captured) throw new ReviewerProtocolError();
        const originalRequest = captured.request;
        const packet = await corroborateTeachingAdjudicator({
          originalResponse: captured.content,
          originalAdjudicator,
          baseRequest: originalRequest,
          parse: (content) =>
            parseIntroAdjudicator(
              content,
              originalRequest.items as readonly IntroAuditItem[],
              originalRequest.criticisms!
            ),
          request: (request, parse, capture) =>
            requestRole(request, parse, 'corroborator', offset, capture),
        });
        const { adjudicator } = packet;
        reviewPackets.push({ offset, critic, ...packet });
        aggregate.push(
          ...adjudicator.items.map(({ index, acceptable, issues, feedback }) => ({
            index: index + offset,
            acceptable,
            issues,
            feedback,
          }))
        );
      }
      aggregate.sort((left, right) => left.index - right.index);
      parsed = introTeachingQualityVerdictSchema.parse({ items: aggregate });
    } else {
      const teachingPrompt = reading
        ? 'class/review-reading-teaching-content.md'
        : options.kind === 'listening'
          ? 'class/review-listening-teaching-content.md'
          : 'class/review-teaching-content.md';
      const genericKind =
        teachingPrompt === 'class/review-teaching-content.md'
          ? (options.kind as 'teaching' | 'explanations' | 'writing' | 'speaking' | 'vocabulary')
          : undefined;
      const aggregate: z.infer<typeof teachingQualityAggregateVerdictSchema>['items'] = [];
      for (let offset = 0; offset < reviewedItems.length; offset += 5) {
        const batch = reviewedItems.slice(offset, offset + 5);
        const readingPassageReview = offset === 0 ? options.readingPassageReview : undefined;
        const listeningPassageReview = offset === 0 ? options.listeningPassageReview : undefined;
        const passageConcernCount = offset === 0 ? (passageReview?.passageFeedback.length ?? 0) : 0;
        const criticAssignment = listeningAudit ? [0] : undefined;
        const criticSchema = buildTeachingCriticJsonSchema(
          batch,
          false,
          reading,
          listeningAudit?.turns,
          criticAssignment,
          options.targetLang
        );
        const critic = await requestRole(
          {
            ...options,
            items: listeningAudit ? batch.slice(0, 1) : batch,
            prompt: listeningAudit ? 'class/review-listening-passage.md' : teachingPrompt,
            readingPassageReview,
            listeningPassageReview: listeningAudit ? undefined : listeningPassageReview,
            listeningTurns: listeningAudit?.turns,
            criticAssignment,
            jsonSchema: criticSchema,
            variables: {
              ...reviewVariables,
              ...(genericKind
                ? genericTeachingReviewVariables(genericKind, 'critic', options.exerciseMode)
                : {}),
              TEACHING_REVIEW_ROLE: 'critic',
              OUTPUT_SCHEMA_INSTRUCTIONS: structuredOutputInstructions(
                options.ai.provider,
                criticSchema.schema
              ),
            },
            maxTokens: 4096,
          },
          (content, fixed) =>
            parseTeachingCriticResponse(
              content,
              fixed.items,
              reading,
              fixed.listeningTurns,
              fixed.criticAssignment,
              fixed.variables.TARGET
            ),
          'critic',
          offset
        );
        const adjudicatorSchema = buildTeachingAdjudicatorJsonSchema(
          batch,
          critic,
          false,
          passageConcernCount,
          reading,
          listeningAudit?.turns,
          criticAssignment,
          options.targetLang,
          options.exerciseMode === 'vocabulary_recall'
        );
        let captured:
          { content: string; request: Parameters<typeof requestTeachingReview>[0] } | undefined;
        const originalAdjudicator = await requestRole(
          {
            ...options,
            items: batch,
            criticisms: critic,
            prompt: teachingPrompt,
            readingPassageReview,
            listeningPassageReview,
            listeningTurns: listeningAudit?.turns,
            criticAssignment,
            jsonSchema: adjudicatorSchema,
            variables: {
              ...reviewVariables,
              ...(genericKind
                ? genericTeachingReviewVariables(genericKind, 'adjudicator', options.exerciseMode)
                : {}),
              TEACHING_REVIEW_ROLE: 'adjudicator',
              OUTPUT_SCHEMA_INSTRUCTIONS: structuredOutputInstructions(
                options.ai.provider,
                adjudicatorSchema.schema
              ),
            },
            maxTokens: 4096,
          },
          (content, fixed) =>
            parseTeachingAdjudicatorResponse(
              content,
              fixed.items,
              fixed.criticisms!,
              (fixed.readingPassageReview ?? fixed.listeningPassageReview)?.passageFeedback
                .length ?? 0,
              reading,
              fixed.listeningTurns,
              fixed.criticAssignment,
              fixed.variables.TARGET,
              fixed.exerciseMode === 'vocabulary_recall'
            ),
          'adjudicator',
          offset,
          (content, request) => {
            captured = { content, request };
          }
        );
        if (!captured) throw new ReviewerProtocolError();
        const originalRequest = captured.request;
        const packet = await corroborateTeachingAdjudicator({
          originalResponse: captured.content,
          originalAdjudicator,
          baseRequest: originalRequest,
          parse: (content) =>
            parseTeachingAdjudicatorResponse(
              content,
              originalRequest.items,
              originalRequest.criticisms!,
              passageConcernCount,
              reading,
              originalRequest.listeningTurns,
              originalRequest.criticAssignment,
              originalRequest.variables.TARGET,
              originalRequest.exerciseMode === 'vocabulary_recall'
            ),
          request: (request, parse, capture) =>
            requestRole(request, parse, 'corroborator', offset, capture),
        });
        const { adjudicator } = packet;
        genericPackets.push({ offset, criticAssignment, critic, ...packet });
        aggregate.push(
          ...adjudicator.items.map(({ index, acceptable, issues, feedback }) => ({
            index: offset + index,
            acceptable,
            issues,
            feedback,
          }))
        );
      }
      aggregate.sort((left, right) => left.index - right.index);
      if (
        passageReview &&
        genericPackets.filter((packet) => packet.adjudicator.passageConcernDecisions !== undefined)
          .length !== 1
      )
        throw new ReviewerProtocolError();
      parsed = teachingQualityAggregateVerdictSchema.parse({ items: aggregate });
    }
    if (parsed.items.some((item) => !item.acceptable || item.issues.length > 0)) {
      const issues = [...new Set(parsed.items.flatMap((item) => item.issues))];
      logger.warn('Teaching quality review rejected content', { kind: options.kind, issues });
      const candidate = introAudit
        ? introAuditEvidence(introAudit)
        : [
            {
              reviewContract: 'teaching_critic_adjudicator',
              ...(options.exerciseMode ? { exerciseMode: options.exerciseMode } : {}),
              outerVerdict: 'derived_adjudicated_summary',
              items: listeningAudit ? options.items : reviewedItems,
              ...(listeningAudit ? { listeningAudit } : {}),
              ...(options.readingPassageReview
                ? { readingPassageReview: options.readingPassageReview }
                : {}),
              ...(options.listeningPassageReview
                ? { listeningPassageReview: options.listeningPassageReview }
                : {}),
              ...(options.listeningSource !== undefined
                ? { listeningSource: options.listeningSource }
                : {}),
              reviewPackets: genericPackets,
            },
          ];
      let failure = captureTeachingFailure(options.kind, candidate, parsed);
      if (options.kind === 'listening' && listeningAudit && failure.reviews[0].candidate === null)
        failure = captureTeachingFailure(
          options.kind,
          [
            {
              reviewContract: 'listening_candidate_diagnostic',
              listeningAudit,
              ...(options.listeningSource !== undefined
                ? { listeningSource: options.listeningSource }
                : {}),
            },
          ],
          parsed
        );
      const rejection = new TeachingQualityRejectionError(
        issues,
        options.kind === 'intro'
          ? aggregateIntroFeedback(
              parsed.items.filter((item) => !item.acceptable || item.issues.length > 0),
              reviewedItems,
              failure
            )
          : parsed.items
              .filter((item) => !item.acceptable || item.issues.length > 0)
              .map(({ index, feedback }) => ({ index, feedback })),
        failure
      );
      if (
        reading &&
        genericPackets.some((packet) =>
          packet.adjudicator.passageConcernDecisions?.some(
            (decision) => decision.decision === 'supported'
          )
        )
      )
        supportedReadingPassageFailures.add(rejection);
      if (
        reading &&
        genericPackets.some((packet) =>
          packet.adjudicator.items.some((item) =>
            item.findings.some((finding) => finding.fieldPath[0] === 'passageText')
          )
        )
      )
        readingPassageTextFailures.add(rejection);
      if (!introAudit)
        issuedTeachingFailures.set(rejection, {
          kind: options.kind,
          items: JSON.stringify(listeningAudit ? options.items : reviewedItems),
          failure: JSON.stringify(failure),
          issues: JSON.stringify(rejection.issues),
          feedback: JSON.stringify(rejection.feedback),
          ...(options.kind === 'listening'
            ? { listeningCandidate: structuredClone(candidate) }
            : {}),
        });
      if (introAudit && !options.previousIntroRejection) {
        const storedItems = JSON.parse(
          JSON.stringify(allReviewedItems)
        ) as readonly IntroAuditItem[];
        priorIntroReviews.set(rejection, {
          ai: options.ai,
          selection: {
            provider: options.ai.provider,
            model: options.ai.model,
            endpoint: options.ai.endpoint,
            isolatedImage: options.ai.isolatedImage,
            userId: options.ai.execution.userId,
            signal: options.ai.execution.signal,
            signalAborted: options.ai.execution.signal?.aborted ?? false,
            apiKey: options.ai.apiKey,
            credentialFingerprint: learningCredentialFingerprint(options.ai.execution.credential),
            authorize: options.ai.execution.authorize,
            onCleanupError: options.ai.execution.onCleanupError,
            learningSelection: options.ai.execution.learningSelection
              ? structuredClone(options.ai.execution.learningSelection)
              : undefined,
            initialA1Class: options.ai.execution.initialA1Class,
            providerRequest: options.ai.execution.providerRequest,
            isolatedWorkspace: options.ai.execution.isolatedWorkspace
              ? {
                  directory: options.ai.execution.isolatedWorkspace.directory,
                  markCleanupUnconfirmed:
                    options.ai.execution.isolatedWorkspace.markCleanupUnconfirmed,
                }
              : undefined,
            registerAudioEpisode: options.ai.execution.registerAudioEpisode,
          },
          provider: options.provider,
          userId: options.userId,
          context: introReviewContext(options),
          candidate: JSON.stringify(options.items),
          failure,
          failureEvidence: JSON.stringify(failure),
          issuesEvidence: JSON.stringify(rejection.issues),
          feedbackEvidence: JSON.stringify(rejection.feedback),
          introContext: JSON.parse(JSON.stringify(introAudit.introContext)),
          items: storedItems,
          verdict: introTeachingQualityVerdictSchema.parse(parsed),
          reviewPackets: structuredClone(introAudit.reviewPackets ?? []),
          consumed: false,
        });
      }
      throw rejection;
    }
    requireUnchangedReview();
  } catch (error) {
    retainReviewerProtocolEvidence(error, protocolEvidence);
    throw error;
  }
}

function takePriorIntroReview(
  options: {
    ai: CapturedLearningAi;
    provider: AIProvider;
    userId: string;
    level: string;
    nativeLang: string;
    targetLang: string;
    lessonContext?: { title: string; objective: string; grammarPoints: readonly string[] };
    items: readonly unknown[];
  },
  currentItems: readonly IntroAuditItem[],
  rejection: TeachingQualityRejectionError
): void {
  const prior = priorIntroReviews.get(rejection);
  if (!prior || prior.consumed || !priorReceiptIsIntact(prior, rejection))
    throw new ReviewerProtocolError(authenticIntroTeachingFailure(rejection));
  prior.consumed = true;
  prior.selection.signal?.throwIfAborted();
  if (
    prior.ai !== options.ai ||
    prior.provider !== options.provider ||
    prior.userId !== options.userId ||
    prior.context !== introReviewContext(options) ||
    prior.selection.provider !== options.ai.provider ||
    prior.selection.model !== options.ai.model ||
    prior.selection.endpoint !== options.ai.endpoint ||
    prior.selection.isolatedImage !== options.ai.isolatedImage ||
    prior.selection.userId !== options.ai.execution.userId ||
    prior.selection.signal !== options.ai.execution.signal ||
    prior.selection.signalAborted !== (options.ai.execution.signal?.aborted ?? false) ||
    prior.selection.apiKey !== options.ai.apiKey ||
    prior.selection.credentialFingerprint !==
      learningCredentialFingerprint(options.ai.execution.credential) ||
    prior.selection.authorize !== options.ai.execution.authorize ||
    prior.selection.onCleanupError !== options.ai.execution.onCleanupError ||
    !isDeepStrictEqual(prior.selection.learningSelection, options.ai.execution.learningSelection) ||
    prior.selection.initialA1Class !== options.ai.execution.initialA1Class ||
    prior.selection.providerRequest !== options.ai.execution.providerRequest ||
    !isDeepStrictEqual(prior.selection.isolatedWorkspace, options.ai.execution.isolatedWorkspace) ||
    prior.selection.registerAudioEpisode !== options.ai.execution.registerAudioEpisode
  )
    throw new ReviewerProtocolError(authenticIntroTeachingFailure(rejection));

  const priorAddresses = new Set(prior.items.map((item) => introAuditAddressKey(item.address)));
  const currentAddresses = new Set(currentItems.map((item) => introAuditAddressKey(item.address)));
  const rejectedVisual = prior.items.some((item, index) => {
    if (item.address.field !== 'visuals') return false;
    const verdict = prior.verdict.items[index];
    return verdict && (!verdict.acceptable || verdict.issues.length > 0);
  });
  if (
    priorAddresses.size !== prior.items.length ||
    currentAddresses.size !== currentItems.length ||
    [...currentAddresses].some((address) => !priorAddresses.has(address)) ||
    [...priorAddresses].some(
      (address) => !currentAddresses.has(address) && !(address === 'visuals' && rejectedVisual)
    )
  )
    throw new ReviewerProtocolError(authenticIntroTeachingFailure(rejection));
}

function priorReceiptIsIntact(
  prior: PriorIntroReview,
  rejection: TeachingQualityRejectionError
): boolean {
  const evidence = prior.failure.reviews[0];
  const sourceIntro = prior.introContext;
  return (
    prior.failure === rejection.teachingFailure &&
    prior.failureEvidence === JSON.stringify(rejection.teachingFailure) &&
    prior.issuesEvidence === JSON.stringify(rejection.issues) &&
    prior.feedbackEvidence === JSON.stringify(rejection.feedback) &&
    prior.failure.kind === 'intro' &&
    prior.failure.reviews.length === 1 &&
    (evidence?.candidate ===
      JSON.stringify(
        introAuditEvidence({
          introContext: sourceIntro,
          items: prior.items,
          reviewPackets: prior.reviewPackets,
        })
      ) ||
      evidence?.omitted === 'size_limit') &&
    JSON.stringify(evidence?.verdict) === JSON.stringify(prior.verdict) &&
    Boolean(sourceIntro) &&
    JSON.stringify([sourceIntro]) === prior.candidate
  );
}
