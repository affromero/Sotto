// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { practicePreparingSchema } from '@sotto/shared';
import { reviewFixture } from '../../lib/learning-map/adaptation/fixtures';

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  requirements: vi.fn(),
  admit: vi.fn(),
  resume: vi.fn(),
  submit: vi.fn(),
  course: vi.fn(),
  vocab: vi.fn(),
  grammar: vi.fn(),
  sessions: vi.fn(),
  memoryCourse: vi.fn(),
  bindings: vi.fn(),
  states: vi.fn(),
}));
vi.mock('@/lib/api-keys', () => ({ authenticateRequest: mocks.authenticate }));
vi.mock('@/lib/learning/skill-requirements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/learning/skill-requirements')>()),
  resolveSkillRequirements: mocks.requirements,
}));
vi.mock('@/lib/practice/preparation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/practice/preparation')>()),
  requestPracticePreparation: mocks.admit,
}));
vi.mock('@/lib/practice/resume', () => ({ resumePractice: mocks.resume }));
vi.mock('@/lib/practice-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/practice-service')>()),
  submitPractice: mocks.submit,
}));
vi.mock('@/lib/prisma', () => ({
  prismaUnfiltered: { practiceSession: { findMany: mocks.sessions } },
  prisma: {
    course: { findFirst: mocks.course, findUnique: mocks.memoryCourse },
    learningLevelBinding: { findMany: mocks.bindings },
    learnerObjectiveState: { findMany: mocks.states },
    learnerVocab: { count: mocks.vocab },
    learnerGrammar: { count: mocks.grammar },
    practiceSession: { findMany: mocks.sessions },
  },
}));
import {
  POST as startPost,
  GET as overviewGet,
} from '@/app/api/v1/courses/[courseId]/practice/route';
import { POST as submitPost } from '@/app/api/v1/practice/[sessionId]/submit/route';
import { PracticeCourseNotFoundError, PracticeSessionNotFoundError } from '@/lib/practice-service';
import { PreparationConflictError } from '@/lib/classes/preparation-state';
import { ProviderCreditsExhaustedError } from '@/lib/providers/shared/speech-availability';
import { SpeechRetryError } from '@/lib/providers/speech/retry-window';
import { practicePreparationProgress } from '@/lib/practice/preparation';
import { practicePreparationSchema } from '@/lib/practice/preparation-state';

const courseParams = { params: Promise.resolve({ courseId: 'c1' }) };
const sessionParams = { params: Promise.resolve({ sessionId: 'ps1' }) };
const jsonReq = (body: unknown) =>
  new NextRequest('http://localhost/api/v1/practice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', authorization: 'Bearer test-device' },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.authenticate.mockResolvedValue({ userId: 'u1' });
  mocks.memoryCourse.mockResolvedValue({ nativeLang: 'en', targetLang: 'es', currentLevel: 'A1' });
  mocks.bindings.mockResolvedValue([]);
  mocks.states.mockResolvedValue([]);
  mocks.admit.mockResolvedValue({ id: randomUUID(), sessionId: randomUUID(), status: 'QUEUED' });
});

describe('Practice HTTP contract', () => {
  it('keeps an optional plan private and checks oral access without starting practice', async () => {
    const request = new NextRequest('http://localhost/api/v1/courses/c1/practice?view=plan');
    mocks.course.mockResolvedValueOnce(null);
    expect((await overviewGet(request, courseParams)).status).toBe(404);
    mocks.course.mockResolvedValue({
      id: 'c1',
      currentLevel: 'A1',
      nativeLang: 'en',
      targetLang: 'es',
      user: { timezone: 'UTC' },
    });
    mocks.requirements.mockResolvedValue({
      skills: {
        LISTENING: { state: 'EXEMPT_NO_PROVIDER' },
        SPEAKING: { state: 'EXEMPT_NO_PROVIDER' },
        GRAMMAR: { state: 'REQUIRED' },
        READING: { state: 'REQUIRED' },
        WRITING: { state: 'REQUIRED' },
      },
    });
    mocks.vocab.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    mocks.grammar.mockResolvedValue(3);
    mocks.sessions.mockResolvedValue([]);
    const response = await overviewGet(request, courseParams);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      days: 0,
      passage: null,
      steps: [
        { kind: 'GRAMMAR', due: 3 },
        { kind: 'READING', due: 0 },
        { kind: 'WRITING', due: 0 },
      ],
    });
    expect(mocks.admit).not.toHaveBeenCalled();
  });
  it('passes the complete explicit lower-level selection to durable admission', async () => {
    const learningSelection = {
      catalogVersion: 1,
      nodeIds: ['de.a1.grammar.word-order'],
      level: 'A1',
      materialFocusId: 'owned-source',
    };
    const response = await startPost(
      jsonReq({ kind: 'GRAMMAR', requestId: randomUUID(), learningSelection }),
      courseParams
    );
    expect(response.status).toBe(202);
    expect(practicePreparingSchema.parse(await response.json()).message).toMatch(/saved/);
    expect(mocks.admit).toHaveBeenCalledWith(
      'c1',
      'GRAMMAR',
      expect.objectContaining({ userId: 'u1' }),
      expect.objectContaining({ learningSelection })
    );
  });

  it.each([
    { kind: 'GRAMMAR', learningSelection: { catalogVersion: 1, nodeIds: [], level: 'A1' } },
    {
      kind: 'GRAMMAR',
      learningSelection: { catalogVersion: null, nodeIds: ['canonical'], level: 'A1' },
    },
    { kind: 'GRAMMAR', unreviewedDifficulty: 'C2' },
  ])('rejects an incomplete or unrecognized selection %j', async (body) => {
    expect((await startPost(jsonReq(body), courseParams)).status).toBe(400);
  });
  it('returns the speech retry window before accepting work', async () => {
    mocks.admit.mockRejectedValue(new SpeechRetryError(Date.now() + 60_000));
    const response = await startPost(jsonReq({ kind: 'FULL' }), courseParams);
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(await response.json()).toMatchObject({ code: 'SPEECH_RATE_LIMITED', retryAfter: 60 });
  });

  it('explains the explicit choices when credits prevent FULL generation', async () => {
    mocks.admit.mockRejectedValue(new ProviderCreditsExhaustedError('cartesia'));
    const response = await startPost(jsonReq({ kind: 'FULL' }), courseParams);
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      code: 'PROVIDER_CREDITS_EXHAUSTED',
      error: expect.stringContaining('select local speech'),
    });
  });

  it('acknowledges durable FULL preparation with a saved identity and public status', async () => {
    const response = await startPost(
      jsonReq({ kind: 'FULL', requestId: randomUUID(), focusTargetId: 'ft1' }),
      courseParams
    );
    expect(response.status).toBe(202);
    const progress = practicePreparingSchema.parse(await response.json());
    expect(progress.preparationStatus).toBe('QUEUED');
    expect(progress.message).toMatch(/saved/);
    expect(progress.canRecover).toBe(false);
    expect(progress).not.toHaveProperty('selection');
    expect(progress).not.toHaveProperty('grant');
    expect(mocks.admit).toHaveBeenCalledWith(
      'c1',
      'FULL',
      expect.objectContaining({ userId: 'u1' }),
      expect.objectContaining({ focusTargetId: 'ft1' })
    );
  });

  it('reports running practice without claiming audio is being generated', () => {
    const id = randomUUID();
    const operation = practicePreparationSchema.parse({
      id,
      sessionId: id,
      courseId: 'course',
      userId: 'learner',
      instanceId: randomUUID(),
      courseCreatedAt: 1,
      userCreatedAt: 1,
      createdAt: 1,
      availableAt: 1,
      expiresAt: 1000,
      updatedAt: 1,
      maxProviderRequests: 20,
      selection: { provider: 'local', model: 'fixture', credentialFingerprint: null },
      grant: { id, revision: randomUUID(), fingerprint: 'a'.repeat(64) },
      inputFingerprint: 'b'.repeat(64),
      speechFingerprint: 'c'.repeat(64),
      status: 'RUNNING',
      audioEpisodeIds: [],
      failure: null,
      unavailableReason: null,
      focusTargetId: null,
    });
    const progress = practicePreparingSchema.parse(practicePreparationProgress(operation));
    expect(progress.message).toMatch(/preparing exercises/i);
    expect(progress.message).not.toMatch(/audio/i);
  });

  it('returns already published material when the original admission acknowledgement is retried', async () => {
    mocks.admit.mockResolvedValue({ sessionId: 'ps1', status: 'COMPLETED' });
    mocks.resume.mockResolvedValue({ status: 'ready', sessionId: 'ps1', kind: 'VOCAB', items: [] });
    const response = await startPost(
      jsonReq({ kind: 'VOCAB', requestId: randomUUID() }),
      courseParams
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ready', sessionId: 'ps1' });
  });

  it.each([{ kind: 'invalid' }, { kind: 'FULL', requestId: 'invalid' }])(
    'rejects malformed practice admission %j',
    async (body) => {
      expect((await startPost(jsonReq(body), courseParams)).status).toBe(400);
    }
  );

  it('surfaces an admission conflict rather than claiming a practice was created', async () => {
    mocks.admit.mockRejectedValue(
      new PreparationConflictError('The request was already discarded.')
    );
    const response = await startPost(jsonReq({ kind: 'FULL' }), courseParams);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/discarded/) });
  });

  it('requires authentication and an owned course', async () => {
    mocks.authenticate.mockResolvedValue(null);
    expect((await startPost(jsonReq({ kind: 'VOCAB' }), courseParams)).status).toBe(401);
    mocks.authenticate.mockResolvedValue({ userId: 'u1' });
    mocks.admit.mockRejectedValue(new PracticeCourseNotFoundError('Unknown course'));
    expect((await startPost(jsonReq({ kind: 'VOCAB' }), courseParams)).status).toBe(404);
  });

  it('returns the saved completion receipt including explanations and productive grading counts', async () => {
    const result = {
      score: 0.4,
      correct: 1,
      total: 4,
      answered: 2,
      graded: 2,
      itemFeedback: [
        {
          itemId: 'v0',
          prompt: 'Choose a greeting',
          selectedIndex: 1,
          correctIndex: 0,
          selectedAnswer: 'Bye',
          correctAnswer: 'Hello',
          correct: false,
          explanation: 'Hello opens a conversation.',
        },
      ],
    };
    mocks.submit.mockResolvedValue(result);
    const response = await submitPost(
      jsonReq({ answers: [{ itemId: 'v0', selectedIndex: 1 }] }),
      sessionParams
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
  });

  it('returns a missing-session error instead of another learner’s results', async () => {
    mocks.submit.mockRejectedValue(new PracticeSessionNotFoundError('Unknown session'));
    expect((await submitPost(jsonReq({ answers: [] }), sessionParams)).status).toBe(404);
  });

  it('rejects an invalid answer body', async () => {
    expect((await submitPost(jsonReq({ answers: 'invalid' }), sessionParams)).status).toBe(400);
  });

  it('shows due counts and preparation failures in the owner’s recent history', async () => {
    mocks.course.mockResolvedValue({ id: 'c1', currentLevel: 'A1', targetLang: 'es' });
    mocks.vocab.mockResolvedValueOnce(7).mockResolvedValueOnce(20);
    mocks.grammar.mockResolvedValue(3);
    mocks.sessions.mockResolvedValue([
      {
        id: 'ps1',
        courseId: 'c1',
        kind: 'FULL',
        status: 'FAILED',
        score: null,
        vocabularyStudy: null,
      },
    ]);
    const response = await overviewGet(
      new NextRequest('http://localhost/api/v1/practice'),
      courseParams
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      due: { vocab: 7, grammar: 3 },
      totalVocab: 20,
      recent: [{ status: 'FAILED' }],
    });
  });
  it('identifies saved vocabulary formats without exposing private cards', async () => {
    mocks.course.mockResolvedValue({ id: 'c1', currentLevel: 'A1', targetLang: 'es' });
    mocks.vocab.mockResolvedValue(0);
    mocks.grammar.mockResolvedValue(0);
    const modes = ['FLASHCARDS', 'MEANING_RECALL', 'WORD_RECALL', 'LISTENING_RECALL'];
    mocks.sessions.mockResolvedValue([
      {
        id: 'legacy',
        courseId: 'c1',
        kind: 'VOCAB',
        status: 'ACTIVE',
        score: null,
        vocabularyStudy: null,
      },
      ...modes.map((mode) => {
        const id = randomUUID();
        return {
          id,
          courseId: 'c1',
          kind: 'VOCAB',
          status: 'ACTIVE',
          score: null,
          vocabularyStudy: {
            version: 1,
            normalization: 'unicode-v1',
            requestId: id,
            courseId: 'c1',
            userId: 'u1',
            mode,
            support: null,
            nativeLang: 'en',
            targetLang: 'es',
            requestedWordIds: [],
            cards: [
              {
                id: randomUUID(),
                wordId: 'private-word',
                lemma: 'secret-lemma',
                meaning: 'secret-answer',
                acceptedMeanings: [],
                listeningPresentedAt: null,
                response: null,
              },
            ],
          },
        };
      }),
    ]);
    const response = await overviewGet(
      new NextRequest('http://localhost/api/v1/practice'),
      courseParams
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(
      body.recent.map((session: { vocabularyFormat: string }) => session.vocabularyFormat)
    ).toEqual(['GENERATED', ...modes]);
    expect(JSON.stringify(body)).not.toContain('secret-answer');
    expect(JSON.stringify(body)).not.toContain('secret-lemma');
    expect(JSON.stringify(body)).not.toContain('private-word');
    expect(JSON.stringify(body)).not.toContain('vocabularyStudy');
  });

  it('does not publish a malformed or foreign vocabulary study', async () => {
    mocks.course.mockResolvedValue({ id: 'c1', currentLevel: 'A1', targetLang: 'es' });
    mocks.vocab.mockResolvedValue(0);
    mocks.grammar.mockResolvedValue(0);
    mocks.sessions.mockResolvedValue([
      {
        id: randomUUID(),
        courseId: 'c1',
        kind: 'VOCAB',
        status: 'ACTIVE',
        score: null,
        vocabularyStudy: { userId: 'another-user' },
      },
    ]);
    const response = await overviewGet(
      new NextRequest('http://localhost/api/v1/practice'),
      courseParams
    );
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('another-user');
  });

  it('does not reveal a valid study owned by another learner', async () => {
    const id = randomUUID();
    mocks.course.mockResolvedValue({ id: 'c1', currentLevel: 'A1', targetLang: 'es' });
    mocks.vocab.mockResolvedValue(0);
    mocks.grammar.mockResolvedValue(0);
    mocks.sessions.mockResolvedValue([
      {
        id,
        courseId: 'c1',
        kind: 'VOCAB',
        status: 'ACTIVE',
        score: null,
        vocabularyStudy: {
          version: 1,
          normalization: 'unicode-v1',
          requestId: id,
          courseId: 'c1',
          userId: 'other-user',
          mode: 'FLASHCARDS',
          support: null,
          nativeLang: 'en',
          targetLang: 'es',
          requestedWordIds: [],
          cards: [
            {
              id: randomUUID(),
              wordId: 'private-word',
              lemma: 'secret-lemma',
              meaning: 'secret-answer',
              acceptedMeanings: [],
              listeningPresentedAt: null,
              response: null,
            },
          ],
        },
      },
    ]);
    const response = await overviewGet(
      new NextRequest('http://localhost/api/v1/practice'),
      courseParams
    );
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('secret-answer');
  });
  it('reports qualified current-band channel reviews separately while preserving broad legacy grammar', async () => {
    const { entry, binding, states } = reviewFixture();
    mocks.course.mockResolvedValue({ id: 'c1', currentLevel: 'A1', targetLang: 'es' });
    mocks.bindings.mockResolvedValue([binding]);
    mocks.states.mockResolvedValue(states);
    mocks.vocab.mockResolvedValue(0);
    mocks.grammar.mockImplementation(async (query: { where: { NOT?: unknown } }) =>
      query.where.NOT ? 1 : 2
    );
    mocks.sessions.mockResolvedValue([]);
    const response = await overviewGet(
      new NextRequest('http://localhost/api/v1/practice'),
      courseParams
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      due: { vocab: 0, grammar: 1, objectives: 1, bySkill: { GRAMMAR: 1, WRITING: 1 } },
    });
    expect(entry.progress.status).toBe('NEEDS_WORK');
  });
});
