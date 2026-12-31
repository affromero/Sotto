// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StartNextClass } from '@/components/learn/StartNextClass';

const mockPush = vi.fn();
const mockRefresh = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush, refresh: mockRefresh }) }));

vi.mock('@/components/landing/GlassOrb', () => ({
  GlassOrb: () => <span data-testid="glass-orb" />,
}));

function jsonResponse(body: unknown, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

describe('StartNextClass', () => {
  it('directs a learner with exhausted sequential lessons to authoritative level requirements', async () => {
    vi.mocked(global.fetch).mockImplementation(async (_url, init) =>
      init?.method === 'POST'
        ? jsonResponse({ requirementsRemaining: true })
        : jsonResponse({ status: 'IDLE' })
    );
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    await screen.findByText('No class is being prepared.');
    fireEvent.click(screen.getByRole('button', { name: /take a class at this level/i }));
    expect(await screen.findByRole('link', { name: 'View level requirements' })).toHaveAttribute(
      'href',
      '/learn/map?course=course-1'
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Review its objectives and readiness before advancing.'
    );
    expect(screen.queryByText('Course complete')).not.toBeInTheDocument();
  });
  it('discards previous course preparation reads when switching courses', async () => {
    const previous = Promise.withResolvers<Response>();
    let signal: AbortSignal | null | undefined;
    vi.mocked(fetch).mockImplementation((url, options) => {
      if (String(url).includes('/old/')) {
        signal = options?.signal;
        return previous.promise;
      }
      return Promise.resolve(jsonResponse({ status: 'IDLE' }));
    });
    const { rerender } = render(
      <StartNextClass profileId="learner" courseId="old" activeClassId={null} />
    );
    rerender(<StartNextClass profileId="learner" courseId="new" activeClassId={null} />);
    expect(await screen.findByText('No class is being prepared.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take a class at this level' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'View preparation details' })).toBeNull();
    expect(signal?.aborted).toBe(true);
    await act(async () => previous.resolve(jsonResponse({ status: 'FAILED' }, 503)));
    expect(screen.queryByText('Could not read class preparation status.')).not.toBeInTheDocument();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it('waits for saved status and resumes the captured learner’s exact preparation', async () => {
    const inspection = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const profile = new Headers(init?.headers).get('x-sotto-expected-profile-id');
      if (profile !== 'learner') return jsonResponse({ error: 'Profile changed' }, 409);
      if (url === '/api/v1/courses/course%2Ftest/generation') return inspection.promise;
      if (
        url === '/api/v1/courses/course%2Ftest/next-class' &&
        JSON.parse(String(init?.body)).resumeOperationId === 'saved'
      )
        return jsonResponse({ done: true });
      return jsonResponse({ error: 'Expected to resume saved preparation' }, 400);
    });
    render(<StartNextClass profileId="learner" courseId="course/test" activeClassId={null} />);
    expect(screen.getByRole('button', { name: /take a class at this level/i })).toBeDisabled();
    await act(async () => {
      inspection.resolve(jsonResponse({ status: 'FAILED', canResume: true, operationId: 'saved' }));
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Resume preparation' }));
    expect(await screen.findByText('Course complete')).toBeInTheDocument();
  });

  it('keeps resumable preparation after a failed restart and explains confirmed cancellation', async () => {
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST')
        return jsonResponse({
          status: 'FAILED',
          canResume: true,
          operationId: 'saved',
          subscriptionReservePercent: 30,
        });
      return JSON.parse(String(init.body)).resumeOperationId === 'saved'
        ? jsonResponse({ cancelled: true }, 409)
        : jsonResponse({ error: 'Could not start a replacement.' }, 503);
    });
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start over' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not start a replacement.');
    fireEvent.click(screen.getByRole('button', { name: 'Resume preparation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Class preparation was cancelled.');
  });

  it('sends the selected reserve when beginning a class', async () => {
    vi.mocked(fetch).mockImplementation(async (_url, options) => {
      if (options?.method !== 'POST') return jsonResponse({ status: 'IDLE' });
      const sent = JSON.parse(String(options.body));
      return sent.subscriptionReservePercent === 30
        ? jsonResponse({ done: true })
        : jsonResponse({ error: 'Expected a 30% reserve' }, 400);
    });
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    await screen.findByText('No class is being prepared.');
    expect(screen.getByLabelText('Percent to leave available')).not.toBeVisible();
    fireEvent.click(screen.getByText('Class options'));
    expect(screen.getByLabelText('Percent to leave available')).toBeVisible();
    expect(screen.getByLabelText('Review rigor')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Percent to leave available'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByText('Class options'));
    expect(screen.getByLabelText('Review rigor')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /take a class at this level/i }));
    expect(await screen.findByText('Course complete')).toBeInTheDocument();
  });

  it('resumes the exact saved preparation even when its class is still present', async () => {
    vi.mocked(fetch).mockImplementation(async (_url, options) => {
      if (options?.method !== 'POST')
        return jsonResponse({
          status: 'FAILED',
          operationId: 'saved',
          canResume: true,
          detail: 'Reserve reached.',
        });
      return JSON.parse(String(options.body)).resumeOperationId === 'saved'
        ? jsonResponse({ done: true })
        : jsonResponse({ error: 'Expected to resume the saved preparation' }, 400);
    });
    render(
      <StartNextClass profileId="learner" courseId="course-1" activeClassId="unpublished-class" />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Resume preparation' }));
    expect(await screen.findByText('Course complete')).toBeInTheDocument();
  });
  it('shows that no class is scheduled without offering empty preparation details', async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      jsonResponse({ status: 'IDLE', detail: 'Waiting to start.' })
    );
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    expect(await screen.findByText('No class is being prepared.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'View preparation details' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /take a class at this level/i })).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps course navigation before the expanded scheduling form', async () => {
    vi.mocked(global.fetch).mockResolvedValue(jsonResponse({ status: 'IDLE' }));
    render(
      <StartNextClass profileId="learner" courseId="course-1" activeClassId={null}>
        <a href="/learn/practice">Practice</a>
      </StartNextClass>
    );
    await screen.findByText('No class is being prepared.');
    fireEvent.click(screen.getByText('Prepare a class later'));
    const navigation = screen.getByRole('link', { name: 'Practice' });
    const scheduler = screen.getByText('Prepare a class later').parentElement!;
    expect(
      navigation.compareDocumentPosition(scheduler) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows an unavailable status when its read fails', async () => {
    vi.mocked(global.fetch).mockResolvedValue(jsonResponse({ error: 'Unavailable' }, 503));
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    expect(await screen.findByText('Could not read class preparation status.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry preparation status' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /take a class at this level/i })).toBeDisabled();
    expect(screen.queryByText('No class is being prepared.')).not.toBeInTheDocument();
  });

  it('keeps a ready class on the course page when viewing preparation details', async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      jsonResponse({ status: 'AVAILABLE', classId: 'class-1', progress: 1, detail: 'Class ready.' })
    );
    render(
      <StartNextClass
        profileId="learner"
        courseId="course-1"
        activeClassId="class-1"
        lesson={<h3>Train tickets</h3>}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'View preparation details' }));
    expect(await screen.findByRole('button', { name: 'Resume active class' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Train tickets' })).toBeVisible();
    expect(screen.getByText('Your class is ready.')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows the saved failure reason without exposing private review content', async () => {
    const reason =
      'The generated lesson did not pass teaching review. You can start a new attempt.';
    vi.mocked(global.fetch).mockImplementation(async (url) =>
      String(url).includes('/preparation?')
        ? jsonResponse({
            aiProvider: 'codex',
            aiModel: 'selected-model',
            availableAt: '2026-10-04T10:00:00Z',
            timeZone: 'UTC',
            maxProviderRequests: null,
            providerRequestsAdmitted: null,
            failureReason: reason,
            events: [],
          })
        : jsonResponse({
            status: 'FAILED',
            operationId: 'failed-operation',
            detail: 'Preparation failed.',
            progress: 0,
          })
    );
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'View preparation details' }));
    expect(await screen.findByText('Preparation activity')).toBeInTheDocument();
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.queryByText(/private candidate/i)).not.toBeInTheDocument();
  });

  it('schedules one bounded preparation with audio deferred', async () => {
    let submitted: Record<string, unknown> | undefined;
    vi.mocked(global.fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/preparation')) {
        submitted = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({ operationId: 'task-1' }, 202);
      }
      if (!submitted) return jsonResponse({ status: 'IDLE' });
      return jsonResponse({
        status: 'GENERATING',
        operationStatus: 'QUEUED',
        detail: 'Scheduled for tomorrow',
        progress: 0,
      });
    });
    const { unmount } = render(
      <StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />
    );
    await screen.findByText('No class is being prepared.');
    fireEvent.click(screen.getByText('Prepare a class later'));
    fireEvent.change(screen.getByLabelText(/preparation time/i), {
      target: { value: '2026-09-28T10:00' },
    });
    fireEvent.change(screen.getByLabelText(/maximum model requests/i), { target: { value: '32' } });
    fireEvent.click(screen.getByRole('button', { name: 'Schedule preparation' }));
    expect(await screen.findByText('Scheduled for tomorrow')).toBeInTheDocument();
    expect(submitted).toMatchObject({ maxProviderRequests: 32, deferAudio: true });
    expect(Date.parse(String(submitted?.availableAt))).toBe(new Date('2026-09-28T10:00').getTime());
    unmount();
  });

  it('keeps cancellation visible until active work settles', async () => {
    let cancelling = false;
    vi.mocked(global.fetch).mockImplementation(async (_url, init) => {
      if (init?.method === 'DELETE') {
        cancelling = true;
        return jsonResponse({ cancelling: true });
      }
      return jsonResponse({
        status: cancelling ? 'CANCELLING' : 'GENERATING',
        detail: cancelling ? 'Waiting for active work to settle.' : 'Preparing your class.',
        progress: 0,
      });
    });
    const { unmount } = render(
      <StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'View preparation details' }));
    expect(await screen.findByText('Preparing your class.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel generation' }));
    expect(await screen.findByText('Waiting for active work to settle.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /take a class at this level/i })
    ).not.toBeInTheDocument();
    unmount();
  });

  it('shows completion when an asynchronous preparation finishes the course', async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      jsonResponse({ status: 'COMPLETED', result: 'done', progress: 1 })
    );
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'View preparation details' }));
    expect(await screen.findByText('Course complete')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('requires acknowledgement before recovery and preserves cleanup failures', async () => {
    let recovery: unknown;
    vi.mocked(global.fetch).mockImplementation(async (_url, init) => {
      if (init?.method === 'PATCH') {
        recovery = JSON.parse(String(init.body));
        return jsonResponse({ error: 'Execution cleanup is not confirmed.' }, 409);
      }
      return jsonResponse({
        status: 'UNRESOLVED',
        detail: 'Preparation was interrupted.',
        progress: 0,
      });
    });
    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'View preparation details' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Preparation was interrupted.');
    const recover = await screen.findByRole('button', { name: 'Check cleanup and recover' });
    expect(recover).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /provider may have charged/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Check cleanup and recover' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/cleanup is not confirmed/i)
    );
    expect(recovery).toEqual({ acknowledgeUnknownOutcome: true });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows the persisted model and consumed request budget', async () => {
    vi.mocked(global.fetch).mockImplementation(async (url) => {
      if (String(url).includes('/preparation?')) {
        return jsonResponse({
          aiProvider: 'meta',
          aiModel: 'muse-spark-1.3',
          availableAt: '2026-09-28T15:00:00Z',
          timeZone: 'America/Bogota',
          maxProviderRequests: 32,
          providerRequestsAdmitted: 3,
          events: [{ sequence: 1, at: 1790607600000, type: 'created' }],
        });
      }
      return jsonResponse({
        operationId: 'task-1',
        status: 'GENERATING',
        detail: 'Preparing your class.',
        progress: 0,
      });
    });
    const { unmount } = render(
      <StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'View preparation details' }));
    expect(await screen.findByText(/3 of 32 model requests admitted/i)).toBeInTheDocument();
    expect(screen.getByText(/meta: muse-spark-1.3/)).toBeInTheDocument();
    unmount();
  });

  it('labels the primary action as taking a class when no class is active', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url === '/api/v1/courses/course-1/next-class') {
        return Promise.resolve(jsonResponse({ classId: 'class-1' }, 201));
      }

      if (url === '/api/v1/courses/course-1/generation') {
        return Promise.resolve(
          jsonResponse({
            status: 'AVAILABLE',
            classId: 'class-1',
            lessonTitle: 'Greetings',
            stage: 'Class ready',
            detail: 'Opening the generated class.',
            progress: 1,
            currentStep: 6,
            totalSteps: 6,
            elapsedSeconds: 12,
          })
        );
      }

      return Promise.resolve({ ok: false, json: async () => ({}) } as Response);
    });

    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);

    await screen.findByText('Your class is ready.');
    fireEvent.click(screen.getByRole('button', { name: /take a class at this level/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/learn/class/class-1'));
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/v1/courses/course-1/next-class',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('checks readiness before resuming an active class', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url === '/api/v1/courses/course-1/generation') {
        return Promise.resolve(
          jsonResponse({
            status: 'AVAILABLE',
            classId: 'class-active',
            lessonTitle: 'Greetings',
            stage: 'Class ready',
            detail: 'Opening the generated class.',
            progress: 1,
            currentStep: 6,
            totalSteps: 6,
            elapsedSeconds: 20,
          })
        );
      }

      return Promise.resolve({ ok: false, json: async () => ({}) } as Response);
    });

    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId="class-active" />);

    await screen.findByText('Your class is ready.');
    fireEvent.click(screen.getByRole('button', { name: /resume active class/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/learn/class/class-active'));
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/v1/courses/course-1/generation',
      expect.objectContaining({ cache: 'no-store' })
    );
  });

  it('keeps active classes inline while listening audio is still rendering', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url === '/api/v1/courses/course-1/generation') {
        return Promise.resolve(
          jsonResponse({
            status: 'GENERATING',
            classId: 'class-active',
            lessonTitle: 'Greetings',
            stage: 'Rendering listening audio',
            detail: 'Generating the listening scene audio.',
            progress: 0.9,
            currentStep: 3,
            totalSteps: 6,
            elapsedSeconds: 30,
          })
        );
      }

      return Promise.resolve({ ok: false, json: async () => ({}) } as Response);
    });

    const { unmount } = render(
      <StartNextClass profileId="learner" courseId="course-1" activeClassId="class-active" />
    );

    await screen.findByText('Generating the listening scene audio.');
    fireEvent.click(screen.getByRole('button', { name: /resume active class/i }));

    expect(await screen.findByText('Generating the listening scene audio.')).toBeInTheDocument();
    expect(screen.getByText('Preparing Greetings')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();

    unmount();
  });

  it('opens a non-generating active class even when presentation material is incomplete', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url === '/api/v1/courses/course-1/generation') {
        return Promise.resolve(
          jsonResponse({
            status: 'AVAILABLE',
            classId: 'class-active',
            lessonTitle: 'Greetings',
            stage: 'Class needs attention',
            detail: 'Open the class to review missing material.',
            progress: 1,
            currentStep: 6,
            totalSteps: 6,
            elapsedSeconds: 30,
          })
        );
      }

      return Promise.resolve({ ok: false, json: async () => ({}) } as Response);
    });

    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId="class-active" />);

    await screen.findByText('Your class is ready.');
    fireEvent.click(screen.getByRole('button', { name: /resume active class/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/learn/class/class-active'));
  });

  it('lets learners cancel an in-progress class generation', async () => {
    const cancellation = Promise.withResolvers<Response>();
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      (url: string, init?: RequestInit) => {
        if (url === '/api/v1/courses/course-1/next-class') {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        }

        if (url === '/api/v1/courses/course-1/generation' && init?.method === 'DELETE') {
          return cancellation.promise;
        }

        if (url === '/api/v1/courses/course-1/generation') {
          return Promise.resolve(
            jsonResponse({
              status: 'GENERATING',
              classId: 'class-1',
              lessonTitle: 'Greetings',
              stage: 'Generating grammar questions',
              detail: 'Building the first section.',
              progress: 0.2,
              currentStep: 1,
              totalSteps: 6,
              elapsedSeconds: 8,
            })
          );
        }

        return Promise.resolve({ ok: false, json: async () => ({}) } as Response);
      }
    );

    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);

    await screen.findByText('Building the first section.');
    fireEvent.click(screen.getByRole('button', { name: /take a class at this level/i }));

    const cancel = await screen.findByRole('button', { name: /cancel generation/i });
    fireEvent.click(cancel);
    expect(screen.getByRole('button', { name: 'Cancelling...' })).toBeDisabled();
    expect(screen.queryByText('Building the first section.')).not.toBeInTheDocument();
    cancellation.resolve(jsonResponse({ cancelled: true }));

    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(global.fetch).toHaveBeenCalledWith('/api/v1/courses/course-1/generation', {
      method: 'DELETE',
      headers: { 'x-sotto-expected-profile-id': 'learner' },
    });
  });

  it('sends selected balanced review mode and review effort when starting a class', async () => {
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/courses/course-1/next-class' && init?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          status: 202,
          json: async () => ({ started: true, operationId: 'op-review-opts', status: 'QUEUED' }),
        } as Response);
      }
      if (url === '/api/v1/courses/course-1/generation') {
        return Promise.resolve(
          jsonResponse({
            status: 'IDLE',
            classId: null,
            lessonTitle: null,
            stage: '',
            detail: '',
            progress: 0,
            currentStep: 0,
            totalSteps: 6,
            elapsedSeconds: null,
          })
        );
      }
      return Promise.resolve({ ok: false, json: async () => ({}) } as Response);
    });

    render(<StartNextClass profileId="learner" courseId="course-1" activeClassId={null} />);
    await screen.findByText('No class is being prepared.');

    fireEvent.click(screen.getByText('Class options'));
    expect(screen.getByRole('combobox', { name: 'Review rigor' })).toHaveValue('thorough');
    expect(screen.getByRole('combobox', { name: 'Review reasoning effort' })).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Review rigor'), { target: { value: 'balanced' } });
    fireEvent.change(screen.getByLabelText('Review reasoning effort'), {
      target: { value: 'low' },
    });
    fireEvent.click(screen.getByRole('button', { name: /take a class at this level/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/courses/course-1/next-class',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ reviewMode: 'balanced', reviewEffort: 'low' }),
        })
      );
    });
  });
});
