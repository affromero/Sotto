import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PracticePanel } from '@/components/learn/PracticePanel';
import { StrictMode } from 'react';

const navigation = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation }));

const savedExercises = (sessionId: string) => ({
  status: 'ready',
  sessionId,
  kind: 'GRAMMAR',
  items: [
    {
      id: 'g0',
      prompt: 'Choose a greeting for Mia.',
      options: ['Hallo', 'Tschüss', 'Morgen', 'Gestern'],
    },
  ],
});

function jsonResponse(body: unknown, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

const OVERVIEW = {
  due: { vocab: 3, grammar: 1 },
  totalVocab: 12,
  recent: [
    { id: 'sess-active', kind: 'FULL', status: 'ACTIVE', score: null },
    { id: 'sess-passed', kind: 'GRAMMAR', status: 'COMPLETED', score: 0.8 },
    { id: 'sess-done', kind: 'READING', status: 'COMPLETED', score: 0.4 },
  ],
};

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(jsonResponse(OVERVIEW));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PracticePanel recent sessions', () => {
  it('keeps skills available and restores reviews and history after a failed course read', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 503));
    render(<PracticePanel courseId="de" courseName="German" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('saved sessions');
    expect(screen.getByRole('button', { name: 'Practice Grammar' })).toBeEnabled();
    expect(screen.queryByRole('link', { name: 'History for German' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: 'History for German' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Practice Grammar, 1 to review' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps history available while switching between course and notes practice', async () => {
    render(<PracticePanel courseId="de" courseName="German" />);
    const history = await screen.findByRole('link', { name: 'History for German' });
    expect(
      screen.getByRole('button', { name: 'Practice Full catch-up, 4 to review' })
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Course notes only' }));
    expect(screen.getByRole('status')).toHaveTextContent('saved notes and uploaded materials');
    expect(screen.getByRole('button', { name: 'Practice Full catch-up' })).toBeEnabled();
    expect(screen.queryByText('Plan a short practice')).not.toBeInTheDocument();
    expect(history).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Course review' }));
    expect(
      screen.getByRole('button', { name: 'Practice Full catch-up, 4 to review' })
    ).toBeEnabled();
    expect(screen.getByText('Plan a short practice')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('returns to the menu when a linked session disappears during navigation', async () => {
    const result = Promise.withResolvers<Response>();
    fetchMock.mockImplementation((path: string) =>
      path.endsWith('/saved') ? result.promise : Promise.resolve(jsonResponse(OVERVIEW))
    );
    render(
      <StrictMode>
        <PracticePanel courseId="de" courseName="German" initialSessionId="saved" />
      </StrictMode>
    );
    expect(screen.getByText('Opening saved practice…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Course review' })).toBeNull();
    result.resolve(jsonResponse({}, 404));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reopened');
    expect(screen.getByRole('button', { name: 'Course review' })).toBeEnabled();
  });

  it('links dictionary sessions by course and session while reopening generated exercises in place', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...OVERVIEW,
        recent: [
          {
            id: 'a',
            kind: 'VOCAB',
            vocabularyFormat: 'FLASHCARDS',
            status: 'ACTIVE',
            score: null,
            startedAt: '2026-11-06T12:00:00.100Z',
          },
          {
            id: 'b',
            kind: 'VOCAB',
            vocabularyFormat: 'FLASHCARDS',
            status: 'ACTIVE',
            score: null,
            startedAt: '2026-11-06T12:00:00.900Z',
          },
          {
            id: 'c',
            kind: 'VOCAB',
            vocabularyFormat: 'GENERATED',
            status: 'ACTIVE',
            score: null,
            startedAt: '2026-11-06T13:00:00.000Z',
          },
          {
            id: 'd',
            kind: 'VOCAB',
            vocabularyFormat: 'MEANING_RECALL',
            status: 'COMPLETED',
            score: 1,
          },
        ],
      })
    );
    render(<PracticePanel courseId="course-1" courseName="German" />);
    expect(await screen.findAllByText('Vocabulary · Flashcards')).toHaveLength(2);
    expect(screen.getByText('Vocabulary · Exercises')).toBeInTheDocument();
    const first = screen.getByRole('link', { name: /Resume Vocabulary · Flashcards.*1 of 2/ });
    const second = screen.getByRole('link', { name: /Resume Vocabulary · Flashcards.*2 of 2/ });
    expect(first).toHaveAttribute('href', '/learn/vocabulary?course=course-1&session=a');
    expect(second).toHaveAttribute('href', '/learn/vocabulary?course=course-1&session=b');
    expect(
      screen.getByRole('link', { name: /View results for Vocabulary · Remember the meaning/ })
    ).toHaveAttribute('href', '/learn/vocabulary?course=course-1&session=d');
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...savedExercises('c'), kind: 'VOCAB' }));
    fireEvent.click(screen.getByRole('button', { name: /Resume Vocabulary · Exercises/ }));
    expect(await screen.findByText('Choose a greeting for Mia.')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/practice/c',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });
  it('shows qualified objective reviews once in full catch-up and in each applicable channel', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...OVERVIEW,
        due: {
          vocab: 3,
          grammar: 1,
          objectives: 2,
          bySkill: { GRAMMAR: 1, READING: 2, WRITING: 1 },
        },
      })
    );
    render(<PracticePanel courseId="course-1" courseName="German" />);
    expect(
      await screen.findByRole('button', { name: 'Practice Full catch-up, 6 to review' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Practice Grammar, 2 to review' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Practice Reading, 2 to review' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Practice Writing, 1 to review' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Practice Vocabulary' })).not.toHaveTextContent(
      'to review'
    );
  });
  it('opens the course dictionary for vocabulary practice without generating a quiz', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);
    fireEvent.click(await screen.findByRole('button', { name: /Practice Vocabulary/ }));
    expect(navigation.push).toHaveBeenCalledWith('/learn/vocabulary?course=course-1');
    expect(fetchMock.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
  });
  it('badges each past session by how it ended', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);

    expect(await screen.findByText('In progress')).toBeInTheDocument();
    expect(screen.getByText('Passed')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
  });

  it('offers to resume active work and view completed results', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);

    const resumeButtons = await screen.findAllByRole('button', {
      name: /^Resume /,
    });
    expect(resumeButtons).toHaveLength(1);
    expect(resumeButtons[0]).toHaveAccessibleName('Resume Full catch-up, Started earlier practice');
    expect(screen.getAllByRole('button', { name: /^View results for / })).toHaveLength(2);
  });

  it('reopens a session in the runner without building a new one', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);
    const resume = await screen.findByRole('button', { name: /^Resume / });

    fetchMock.mockResolvedValueOnce(jsonResponse(savedExercises('sess-active')));
    fireEvent.click(resume);

    expect(await screen.findByText('Choose a greeting for Mia.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/practice/sess-active', {
      signal: expect.any(AbortSignal),
    });
    expect(
      fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    ).toBe(false);
  });

  it('tells the learner to start fresh when a session cannot be reopened', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);
    const resume = await screen.findByRole('button', { name: /^Resume / });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Practice session not found' }, 404));
    fireEvent.click(resume);

    await waitFor(() => {
      expect(screen.getByText(/could not be reopened/i)).toBeInTheDocument();
    });
    expect(screen.queryByText('Choose a greeting for Mia.')).not.toBeInTheDocument();
  });
});

describe('PracticePanel suggestions', () => {
  it('lets learners choose a shorter plan and reread before starting any work', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);
    await screen.findByText('Passed');
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        days: 2,
        input: 1,
        output: 0,
        focus: 3,
        passage: 'Der Zug kommt.',
        targetLang: 'de',
        steps: [
          { kind: 'GRAMMAR', due: 3 },
          { kind: 'WRITING', due: 0 },
          { kind: 'READING', due: 0 },
        ],
      })
    );
    fireEvent.click(screen.getByText('Plan a short practice'));
    expect(await screen.findByRole('button', { name: 'Start writing' })).toBeVisible();
    const activities = screen.getByRole('list', { name: 'Suggested activities' });
    expect(activities).toHaveTextContent('Start grammar');
    expect(activities).toHaveTextContent('Start writing');
    expect(screen.getByText('3 suggested reviews')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '1 activity' }));
    expect(activities).toHaveTextContent('Start grammar');
    expect(screen.getByRole('button', { name: '1 activity' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.queryByRole('button', { name: 'Start writing' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Read a familiar passage aloud'));
    expect(screen.getByText('Der Zug kommt.')).toHaveAttribute('lang', 'de');
    expect(fetchMock.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
    fetchMock.mockResolvedValueOnce(jsonResponse(savedExercises('new-grammar')));
    fireEvent.click(screen.getByRole('button', { name: 'Start grammar' }));
    expect(await screen.findByText('Choose a greeting for Mia.')).toBeVisible();
    const [url, options] = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(url).toBe('/api/v1/courses/course-1/practice');
    expect(JSON.parse(options.body)).toMatchObject({ kind: 'GRAMMAR' });
  });
  it('does not offer a course plan in a limited materials scope', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" initialCourseNotesOnly />);
    await screen.findByText('Passed');
    expect(screen.queryByText('Plan a short practice')).not.toBeInTheDocument();
  });
  it('keeps the regular menu usable when planning is offline and lets the learner retry', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);
    await screen.findByText('Passed');
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 500));
    const plan = screen.getByText('Plan a short practice');
    fireEvent.click(plan);
    expect(await screen.findByRole('alert')).toHaveTextContent('Reopen');
    expect(screen.getByRole('button', { name: /Practice Grammar/ })).toBeEnabled();
    fireEvent.click(plan);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        days: 0,
        input: 0,
        output: 0,
        focus: 0,
        passage: null,
        targetLang: 'de',
        steps: [
          { kind: 'READING', due: 1 },
          { kind: 'GRAMMAR', due: 0 },
          { kind: 'WRITING', due: 0 },
        ],
      })
    );
    fireEvent.click(plan);
    expect(await screen.findByText('1 suggested review')).toBeVisible();
    expect(screen.queryByText('Read a familiar passage aloud')).not.toBeInTheDocument();
  });
});

describe('PracticePanel durable generation', () => {
  it('admits a focused lower-level selection once in StrictMode and returns from its saved result to the map', async () => {
    const selection = {
      catalogVersion: 3,
      level: 'A1' as const,
      nodeIds: ['de.grammar.exact', 'de.situations.exact'],
      materialFocusId: 'owned-source-focus',
    };
    const admissions: Array<{
      kind: string;
      requestId: string;
      learningSelection: unknown;
    }> = [];
    let returned = false;
    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return jsonResponse(OVERVIEW);
      const body = JSON.parse(String(init.body));
      admissions.push(body);
      return jsonResponse({
        ...savedExercises(body.requestId),
        practiceLevel: 'A1',
        submissionResult: { score: 1, correct: 1, total: 1 },
      });
    });
    const { rerender } = render(
      <StrictMode>
        <PracticePanel
          courseId="course-1"
          courseName="German A2"
          initialKind="GRAMMAR"
          initialLearningSelection={selection}
          onComplete={() => {
            returned = true;
          }}
        />
      </StrictMode>
    );
    expect(await screen.findByRole('region', { name: 'Practice result' })).toHaveTextContent(
      '1 of 1 choices correct.'
    );
    expect(
      screen.getByText('Focused practice at A1. Your course level stays the same.')
    ).toBeTruthy();
    expect(admissions).toEqual([
      {
        kind: 'GRAMMAR',
        requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
        learningSelection: selection,
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(returned).toBe(true);
    rerender(<p>Learning map reloaded from saved assessments.</p>);
    expect(screen.getByText('Learning map reloaded from saved assessments.')).toBeTruthy();
    expect(admissions).toHaveLength(1);
  });
  const queued = {
    status: 'preparing',
    sessionId: 'saved-attempt',
    preparationStatus: 'QUEUED',
    message: 'Practice is saved and waiting for a worker.',
    canRecover: false,
  };

  it('shows preparation and failure states in history and can reopen saved generation', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ...OVERVIEW,
        recent: [
          {
            id: 'saved-attempt',
            kind: 'GRAMMAR',
            status: 'GENERATING',
            score: null,
          },
          {
            id: 'failed-attempt',
            kind: 'READING',
            status: 'FAILED',
            score: null,
          },
          {
            id: 'cancelled-attempt',
            kind: 'FULL',
            status: 'CANCELLED',
            score: null,
          },
        ],
      })
    );
    render(<PracticePanel courseId="course-1" courseName="German" />);
    expect(await screen.findByText('Preparing')).toBeInTheDocument();
    expect(screen.getByText('Generation failed')).toBeInTheDocument();
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^View status for Reading/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^View status for Full catch-up/ })).toBeEnabled();
    fetchMock.mockResolvedValueOnce(jsonResponse(queued));
    fireEvent.click(
      screen.getByRole('button', { name: 'Resume Grammar, Started earlier practice' })
    );
    expect(await screen.findByText(queued.message)).toBeInTheDocument();
  });

  it('polls a saved request until exercises publish without submitting another generation request', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);
    await screen.findByText('In progress');
    fetchMock.mockResolvedValueOnce(jsonResponse(queued, 202));
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ...queued,
        preparationStatus: 'RUNNING',
        message: 'Preparing exercises.',
      })
    );
    fetchMock.mockResolvedValueOnce(jsonResponse(savedExercises(queued.sessionId)));
    fireEvent.click(screen.getByRole('button', { name: /^Practice Grammar/ }));
    expect(await screen.findByText(queued.message)).toBeInTheDocument();
    expect(
      await screen.findByText('Choose a greeting for Mia.', {}, { timeout: 4500 })
    ).toBeInTheDocument();
    const admissions = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST'
    );
    expect(admissions).toHaveLength(1);
    expect(JSON.parse(admissions[0][1].body)).toMatchObject({
      kind: 'GRAMMAR',
      requestId: expect.any(String),
    });
  });

  it('can check a lost admission acknowledgement and restore the same paid attempt', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" />);
    await screen.findByText('In progress');
    fetchMock.mockRejectedValueOnce(new TypeError('Connection closed'));
    fireEvent.click(screen.getByRole('button', { name: /^Practice Grammar/ }));
    expect(await screen.findByText(/acknowledgement was lost/)).toBeInTheDocument();
    fetchMock.mockResolvedValueOnce(jsonResponse(savedExercises(queued.sessionId)));
    fireEvent.click(screen.getByRole('button', { name: 'Check saved status' }));
    expect(await screen.findByText('Choose a greeting for Mia.')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'POST'
      )
    ).toHaveLength(1);
  });

  it('scopes practice requests and vocabulary links to course notes only when toggled on', async () => {
    render(<PracticePanel courseId="course-1" courseName="German" initialCourseNotesOnly />);
    await screen.findByText('In progress');

    expect(screen.getByRole('button', { name: 'Course notes only' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.queryByText(/to review$/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Practice Vocabulary' }));
    expect(navigation.push).toHaveBeenCalledWith('/learn/vocabulary?course=course-1&scope=notes');

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ ...savedExercises('sess-notes'), courseNotesOnly: true })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Practice Grammar' }));
    expect(await screen.findByText('Choose a greeting for Mia.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Course notes refresher. Focused only on your saved notes and uploaded materials.'
      )
    ).toBeInTheDocument();

    const postCall = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST'
    );
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      kind: 'GRAMMAR',
      courseNotesOnly: true,
    });
  });
});
