import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { formatLearningFailureDiagnostics } from '@/lib/admin/preparation-failure-format';
import { captureBlindSectionFailure } from '@/lib/classes/section-quality';
import type { GenerationFailure } from '@/lib/classes/quality/generation-failure';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  isUserAdmin: vi.fn(),
  listAdminPreparationFailures: vi.fn(),
}));

vi.mock('@/lib/api-keys', () => ({
  authenticateRequest: (...args: unknown[]) => mocks.authenticateRequest(...args),
}));
vi.mock('@/lib/auth-guards', () => ({
  isUserAdmin: (...args: unknown[]) => mocks.isUserAdmin(...args),
}));
vi.mock('@/lib/admin/preparation-failures', () => ({
  listAdminPreparationFailures: (...args: unknown[]) => mocks.listAdminPreparationFailures(...args),
}));

import { GET } from '@/app/api/v1/admin/preparation-failures/route';

describe('formatLearningFailureDiagnostics', () => {
  it('surfaces generator key vs blind verifier pick for incorrect_key and ambiguous questions', () => {
    const questions = [
      {
        question: 'Completa: Yo _____ español.',
        options: ['hablo', 'hablas', 'habla', 'hablan'],
        correctIndex: 0,
        explanation: 'Con yo se usa hablo.',
      },
      {
        question: 'Completa: Tú _____ café.',
        options: ['bebes', 'tomas', 'bebe', 'toma'],
        correctIndex: 0,
        explanation: 'Con tú se usa bebes.',
      },
    ];
    const blindFailure = captureBlindSectionFailure(
      questions,
      {
        passageAcceptable: true,
        passageFeedback: [],
        issues: [],
        questions: [
          { index: 0, acceptableOptionIndices: [2], issues: [] },
          { index: 1, acceptableOptionIndices: [0, 1], issues: ['ambiguous'] },
        ],
      },
      'explanations'
    );

    const formatted = formatLearningFailureDiagnostics({
      category: 'section_quality',
      teachingFailure: blindFailure,
    });

    expect(formatted.category).toBe('section_quality');
    expect(formatted.primary.reviews).toHaveLength(1);
    const review = formatted.primary.reviews[0]!;
    expect(review.reviewType).toBe('blind_section');
    expect(review.candidateOmitted).toBe(false);
    expect(review.blindQuestions).toEqual([
      expect.objectContaining({
        index: 0,
        rejected: true,
        question: 'Completa: Yo _____ español.',
        keyedIndex: 0,
        keyedOption: 'hablo',
        verifierSelectedIndices: [2],
        verifierSelectedOptions: ['habla'],
        issues: ['incorrect_key'],
      }),
      expect.objectContaining({
        index: 1,
        rejected: true,
        keyedIndex: 0,
        keyedOption: 'bebes',
        verifierSelectedIndices: [0, 1],
        verifierSelectedOptions: ['bebes', 'tomas'],
        issues: ['ambiguous'],
      }),
    ]);
  });

  it('surfaces critic/adjudicator findings, verdict-only rejections, and multi-stage details', () => {
    const candidate = JSON.stringify([
      {
        reviewContract: 'teaching_critic_adjudicator',
        outerVerdict: 'derived_adjudicated_summary',
        items: [
          {
            question: 'Elige la forma correcta: Nosotros _____ en Madrid.',
            options: ['vivimos', 'vives', 'vive', 'viven'],
            correctIndex: 0,
            explanation: 'Con nosotros se usa vivimos.',
          },
          {
            question: 'Elige la forma correcta: Ella _____ un libro.',
            options: ['lee', 'leo', 'lees', 'leen'],
            correctIndex: 0,
            explanation: 'Con ella se usa lee.',
          },
        ],
        reviewPackets: [
          {
            offset: 0,
            critic: {
              items: [
                {
                  index: 0,
                  findings: [
                    {
                      issue: 'level',
                      fieldPath: ['question'],
                      quote: 'Elige la forma correcta',
                      rule: 'A1 directions must be in Russian.',
                      defect: 'Task directions are written in Spanish.',
                      correction: 'Выберите правильную форму.',
                      counterexample: null,
                    },
                  ],
                },
                { index: 1, findings: [] },
              ],
            },
            adjudicator: {
              items: [
                {
                  index: 0,
                  acceptable: false,
                  issues: ['level'],
                  feedback: ['A1 directions must be in Russian.'],
                  findings: [
                    {
                      issue: 'level',
                      fieldPath: ['question'],
                      quote: 'Elige la forma correcta',
                      rule: 'A1 directions must be in Russian.',
                      defect: 'Task directions are written in Spanish.',
                      correction: 'Выберите правильную форму.',
                      counterexample: null,
                    },
                  ],
                  criticDecisions: [
                    {
                      findingIndex: 0,
                      decision: 'supported',
                      reason: 'Spanish instructions violate A1 Russian scaffolding.',
                    },
                  ],
                },
                {
                  index: 1,
                  acceptable: false,
                  issues: ['unsupported'],
                  feedback: ['Answer support witness contradicted option 0.'],
                  findings: [],
                  criticDecisions: [],
                },
              ],
            },
          },
        ],
      },
    ]);

    const failure: GenerationFailure = {
      category: 'teaching_rejected',
      stages: [
        {
          stage: 'grammar',
          category: 'teaching_rejected',
          teachingFailure: {
            kind: 'explanations',
            reviews: [
              {
                candidate,
                verdict: {
                  items: [
                    {
                      index: 0,
                      acceptable: false,
                      issues: ['level'],
                      feedback: ['A1 directions must be in Russian.'],
                    },
                    {
                      index: 1,
                      acceptable: false,
                      issues: ['unsupported'],
                      feedback: ['Answer support witness contradicted option 0.'],
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    };

    const formatted = formatLearningFailureDiagnostics(failure);
    expect(formatted.stages).toHaveLength(1);
    const grammar = formatted.stages[0]!;
    expect(grammar.stage).toBe('grammar');
    const items = grammar.reviews[0]!.teachingItems!;
    expect(items[0]).toMatchObject({
      index: 0,
      acceptable: false,
      issues: ['level'],
      summary: {
        question: 'Elige la forma correcta: Nosotros _____ en Madrid.',
        correctIndex: 0,
      },
      findings: [
        expect.objectContaining({
          issue: 'level',
          fieldPath: ['question'],
          defect: 'Task directions are written in Spanish.',
          correction: 'Выберите правильную форму.',
        }),
      ],
      criticDecisions: [
        expect.objectContaining({
          decision: 'supported',
          criticRule: 'A1 directions must be in Russian.',
        }),
      ],
    });
    expect(items[1]).toMatchObject({
      index: 1,
      acceptable: false,
      issues: ['unsupported'],
      feedback: ['Answer support witness contradicted option 0.'],
      findings: [],
    });
  });

  it('handles outer size_limit omissions, inner blind omissions, and protocol evidence cleanly', () => {
    const formatted = formatLearningFailureDiagnostics({
      category: 'review_protocol',
      teachingFailure: {
        kind: 'explanations',
        reviews: [
          {
            candidate: null,
            omitted: 'size_limit',
            verdict: {
              items: [
                {
                  index: 0,
                  acceptable: false,
                  issues: ['unnatural'],
                  feedback: ['Awkward phrasing.'],
                },
              ],
            },
          },
          {
            candidate: JSON.stringify({
              reviewType: 'blind_section',
              verdictType: 'derived_compatibility_summary',
              blindVerdict: {
                passageAcceptable: true,
                passageFeedback: [],
                issues: [],
                questions: [{ index: 0, acceptableOptionIndices: [], issues: ['incorrect'] }],
              },
              transcript: null,
              questions: null,
              omitted: 'size_limit',
            }),
            verdict: {
              items: [
                {
                  index: 0,
                  acceptable: false,
                  issues: ['incorrect'],
                  feedback: ['Blind summary'],
                },
              ],
            },
          },
        ],
      },
      protocolEvidence: [
        {
          kind: 'explanations',
          role: 'critic',
          offset: 0,
          reason: 'schema',
          pathCodes: ['items'],
          payload: {
            json: JSON.stringify({ response: '{"broken": true}' }),
            byteCount: Buffer.byteLength(JSON.stringify({ response: '{"broken": true}' }), 'utf8'),
            sha256: 'a'.repeat(64),
            omitted: null,
          },
        },
      ],
    });

    expect(formatted.primary.reviews[0]).toMatchObject({
      reviewType: 'omitted',
      candidateOmitted: true,
    });
    expect(formatted.primary.reviews[1]).toMatchObject({
      reviewType: 'blind_section',
      candidateOmitted: true,
      blindQuestions: [
        expect.objectContaining({
          index: 0,
          rejected: true,
          question: null,
          verifierSelectedIndices: [],
          issues: ['incorrect', 'ambiguous'],
        }),
      ],
    });
    expect(formatted.primary.protocolEvidence).toEqual([
      expect.objectContaining({
        kind: 'explanations',
        role: 'critic',
        reason: 'schema',
      }),
    ]);
  });
});

describe('GET /api/v1/admin/preparation-failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated requests with 401 and non-admin requests with 403', async () => {
    mocks.authenticateRequest.mockResolvedValueOnce(null);
    const unauth = await GET(new NextRequest('http://localhost/api/v1/admin/preparation-failures'));
    expect(unauth.status).toBe(401);

    mocks.authenticateRequest.mockResolvedValueOnce({ userId: 'u-learner' });
    mocks.isUserAdmin.mockResolvedValueOnce(false);
    const forbidden = await GET(
      new NextRequest('http://localhost/api/v1/admin/preparation-failures')
    );
    expect(forbidden.status).toBe(403);
    expect(mocks.listAdminPreparationFailures).not.toHaveBeenCalled();
  });

  it('validates query params and returns non-cached diagnostics for admins', async () => {
    mocks.authenticateRequest.mockResolvedValue({ userId: 'u-admin' });
    mocks.isUserAdmin.mockResolvedValue(true);

    const invalid = await GET(
      new NextRequest('http://localhost/api/v1/admin/preparation-failures?limit=999')
    );
    expect(invalid.status).toBe(400);

    mocks.listAdminPreparationFailures.mockResolvedValueOnce([
      {
        operationId: 'op-1',
        courseId: 'course-1',
        diagnostics: { category: 'teaching_rejected', primary: {}, stages: [] },
      },
    ]);
    const ok = await GET(
      new NextRequest(
        'http://localhost/api/v1/admin/preparation-failures?courseId=course-1&limit=10'
      )
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(mocks.listAdminPreparationFailures).toHaveBeenCalledWith({
      courseId: 'course-1',
      limit: 10,
    });
    await expect(ok.json()).resolves.toEqual({
      failures: [expect.objectContaining({ operationId: 'op-1', courseId: 'course-1' })],
    });
  });
});
