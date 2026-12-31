import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LocalPronunciation } from '@/components/learn/vocabulary/LocalPronunciation';

const endpoint = '/api/v1/practice/set/vocabulary/first/audio';
const originalURL = URL;
const liveClips = new Set<string>();
const request = vi.fn<typeof fetch>();
const button = () => screen.getByRole('button');
const prepared = () => Response.json({ status: 'READY', error: null });
const clip = () => new Response('sample', { headers: { 'Content-Type': 'audio/wav' } });

beforeEach(() => {
  request.mockReset();
  liveClips.clear();
  vi.stubGlobal('fetch', request);
  vi.stubGlobal(
    'URL',
    class extends originalURL {
      static createObjectURL(blob: Blob) {
        const url = 'blob:local-' + blob.type;
        liveClips.add(url);
        return url;
      }
      static revokeObjectURL(url: string) {
        liveClips.delete(url);
      }
    }
  );
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Local pronunciation', () => {
  it('names a recap control by its word and waits for the learner to play it', async () => {
    const user = userEvent.setup();
    request.mockResolvedValueOnce(prepared()).mockResolvedValueOnce(clip());
    render(<LocalPronunciation forWord="Bahnhof" endpoint={endpoint} profileId="first" />);
    expect(button()).toHaveAccessibleName('Hear pronunciation · Bahnhof');
    expect(request).not.toHaveBeenCalled();
    await user.click(button());
    expect(await screen.findByRole('button', { name: 'Hear again · Bahnhof' })).toHaveFocus();
  });

  it('keeps playback busy until the learner’s clip starts and releases it on profile change', async () => {
    const user = userEvent.setup();
    const playback = Promise.withResolvers<void>();
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() => playback.promise);
    request.mockResolvedValueOnce(prepared()).mockResolvedValueOnce(clip());
    const { rerender } = render(<LocalPronunciation endpoint={endpoint} profileId="first" />);
    expect(button()).toHaveAccessibleName('Hear pronunciation');
    await user.click(button());
    await waitFor(() => expect(liveClips.has('blob:local-audio/wav')).toBe(true));
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(button()).toHaveTextContent('Preparing');
    expect(request).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({ 'x-sotto-expected-profile-id': 'first' }),
      })
    );
    playback.resolve();
    expect(await screen.findByText('Hear again')).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    rerender(<LocalPronunciation endpoint={endpoint} profileId="second" />);
    expect(liveClips.size).toBe(0);
    request.mockResolvedValueOnce(Response.json({ status: 'FAILED', error: 'Speech is off.' }));
    await user.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent('Speech is off.');
  });

  it('lets a second tap play a blocked clip without sending another request', async () => {
    const user = userEvent.setup();
    request.mockResolvedValueOnce(prepared()).mockResolvedValueOnce(clip());
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
      new DOMException('Requires a user gesture', 'NotAllowedError')
    );
    const { unmount } = render(<LocalPronunciation endpoint={endpoint} profileId="first" />);
    await user.click(button());
    expect(await screen.findByText('Tap to play')).toBeEnabled();
    await user.click(button());
    expect(await screen.findByText('Hear again')).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    unmount();
    expect(liveClips.size).toBe(0);
  });

  it('asks to retry a failed preparation only once, then checks the queued job', async () => {
    vi.useFakeTimers();
    request
      .mockResolvedValueOnce(Response.json({ status: 'FAILED', error: 'Voice offline.' }))
      .mockResolvedValueOnce(Response.json({ status: 'QUEUED', error: null }))
      .mockResolvedValueOnce(prepared())
      .mockResolvedValueOnce(clip());
    render(<LocalPronunciation endpoint={endpoint} profileId="first" />);
    fireEvent.click(button());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole('alert')).toHaveTextContent('Voice offline.');
    fireEvent.click(button());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(button()).toHaveTextContent('Preparing');
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(button()).toHaveTextContent('Hear again');
    expect(
      request.mock.calls.flatMap(([, options]) =>
        options?.body ? [JSON.parse(String(options.body))] : []
      )
    ).toEqual([{ retry: false }, { retry: true }, { retry: false }]);
  });

  it('offers a status check instead of starting over after a slow preparation', async () => {
    vi.useFakeTimers();
    request.mockImplementation(async () => Response.json({ status: 'RUNNING', error: null }));
    render(<LocalPronunciation endpoint={endpoint} profileId="first" />);
    fireEvent.click(button());
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(screen.getByRole('alert')).toHaveTextContent('still preparing');
    request.mockResolvedValueOnce(prepared()).mockResolvedValueOnce(clip());
    fireEvent.click(button());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(button()).toHaveTextContent('Hear again');
    expect(request.mock.calls.at(-2)?.[1]?.body).toBe('{"retry":false}');
  });

  it('rejects unavailable or invalid clips and never asks for generation on a playback retry', async () => {
    const user = userEvent.setup();
    request
      .mockResolvedValueOnce(prepared())
      .mockResolvedValueOnce(
        Response.json({ error: 'Audio disabled for this learner.' }, { status: 422 })
      )
      .mockResolvedValueOnce(prepared())
      .mockResolvedValueOnce(new Response('not an audio file'))
      .mockResolvedValueOnce(prepared())
      .mockResolvedValueOnce(clip());
    render(<LocalPronunciation endpoint={endpoint} profileId="first" />);
    await user.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent('Audio disabled for this learner.');
    await user.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent('No playable audio');
    expect(liveClips.size).toBe(0);
    await user.click(button());
    expect(await screen.findByText('Hear again')).toBeEnabled();
    expect(request.mock.calls.some(([, options]) => options?.body === '{"retry":true}')).toBe(
      false
    );
  });

  it('cancels a pending clip when the learner moves to another word', async () => {
    const user = userEvent.setup();
    const download = Promise.withResolvers<Response>();
    request.mockResolvedValueOnce(prepared()).mockReturnValueOnce(download.promise);
    const { rerender } = render(<LocalPronunciation endpoint={endpoint} profileId="first" />);
    await user.click(button());
    await waitFor(() => expect(button()).toHaveAttribute('aria-disabled', 'true'));
    const pending = request.mock.calls.at(-1)?.[1]?.signal;
    rerender(<LocalPronunciation endpoint="/second/audio" profileId="first" />);
    expect(pending?.aborted).toBe(true);
    download.resolve(clip());
    request.mockResolvedValueOnce(Response.json({ status: 'FAILED', error: 'No voice selected.' }));
    await user.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent('No voice selected.');
    expect(liveClips.size).toBe(0);
  });
});
