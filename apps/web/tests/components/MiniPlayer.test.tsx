import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MiniPlayer } from '@/components/player/MiniPlayer';
import * as AudioPlayerProvider from '@/components/providers/AudioPlayerProvider';

vi.mock('@/components/providers/AudioPlayerProvider');

// Mock WaveformBars to avoid animation dependency in jsdom
vi.mock('@/components/ui/WaveformBars', () => ({
  WaveformBars: ({ className }: { className?: string }) => (
    <div data-testid="waveform-bars" className={className} />
  ),
}));

describe('MiniPlayer', () => {
  const mockPlayer = {
    episodeId: 'test-episode-id',
    episodeTitle: 'Test Episode',
    audioUrl: 'https://example.com/audio.mp3',
    isPlaying: true,
    currentTime: 45,
    duration: 180,
    playbackRate: 1,
    volume: 0.8,
    isMuted: false,
    play: vi.fn(),
    pause: vi.fn(),
    toggle: vi.fn(),
    seek: vi.fn(),
    skip: vi.fn(),
    setPlaybackRate: vi.fn(),
    setVolume: vi.fn(),
    toggleMute: vi.fn(),
    loadEpisode: vi.fn(),
    clearEpisode: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when player is null', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(null as any);
    const { container } = render(<MiniPlayer />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing when episodeId is null', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      episodeId: null,
    });
    const { container } = render(<MiniPlayer />);
    expect(container.firstChild).toBeNull();
  });

  it('renders mini player when episode is loaded', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer episodeTitle="Test Episode" />);
    expect(screen.getByText('Test Episode')).toBeInTheDocument();
  });

  it('displays default title when no episodeTitle provided', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer />);
    expect(screen.getByText('Now Playing')).toBeInTheDocument();
  });

  it('shows Lottie waveform in artwork when playing', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      isPlaying: true,
    });
    render(<MiniPlayer episodeTitle="Test Episode" />);
    expect(screen.getByTestId('waveform-bars')).toBeInTheDocument();
  });

  it('displays first letter of episode title in artwork when paused', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      isPlaying: false,
    });
    render(<MiniPlayer episodeTitle="Test Episode" />);
    expect(screen.getByText('T')).toBeInTheDocument();
  });

  it('displays P in artwork when no title provided and paused', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      isPlaying: false,
    });
    render(<MiniPlayer />);
    expect(screen.getByText('P')).toBeInTheDocument();
  });

  it('shows pause button when playing', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      isPlaying: true,
    });
    render(<MiniPlayer />);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('shows play button when paused', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      isPlaying: false,
    });
    render(<MiniPlayer />);
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });

  it('calls toggle when play button is clicked', async () => {
    const user = userEvent.setup();
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer />);
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(mockPlayer.toggle).toHaveBeenCalled();
  });

  it('calls onExpand when artwork is clicked', async () => {
    const user = userEvent.setup();
    const onExpand = vi.fn();
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer onExpand={onExpand} />);
    await user.click(screen.getByRole('button', { name: 'Expand player' }));
    expect(onExpand).toHaveBeenCalled();
  });

  it('calls onExpand when info section is clicked', async () => {
    const user = userEvent.setup();
    const onExpand = vi.fn();
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer episodeTitle="Test Episode" onExpand={onExpand} />);
    await user.click(screen.getByText('Test Episode'));
    expect(onExpand).toHaveBeenCalled();
  });

  it('keeps the artwork and episode title keyboard accessible before playback controls', async () => {
    const user = userEvent.setup();
    const onExpand = vi.fn();
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer episodeTitle="Ordering lunch" onExpand={onExpand} onClose={vi.fn()} />);

    await user.tab();
    expect(screen.getByRole('button', { name: 'Expand player' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: /Ordering lunch/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onExpand).toHaveBeenCalled();
    await user.tab();
    expect(screen.getByRole('slider', { name: 'Seek' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close player' })).toHaveFocus();
  });

  it('renders close button when onClose is provided', () => {
    const onClose = vi.fn();
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer onClose={onClose} />);
    expect(screen.getByRole('button', { name: 'Close player' })).toBeInTheDocument();
  });

  it('does not render close button when onClose is not provided', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer />);
    expect(screen.queryByRole('button', { name: 'Close player' })).not.toBeInTheDocument();
  });

  it('calls onClose when close button is clicked', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue(mockPlayer);
    render(<MiniPlayer onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Close player' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('exposes elapsed and total time and seeks to a selected position in seconds', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      currentTime: 90,
      duration: 180,
    });
    render(<MiniPlayer />);
    const seek = screen.getByRole('slider', { name: 'Seek' });
    expect(seek).toHaveValue('90');
    expect(seek).toHaveAttribute('aria-valuetext', '1:30 of 3:00');
    expect(seek).toHaveAttribute('max', '180');
    fireEvent.change(seek, { target: { value: '42.5' } });
    expect(mockPlayer.seek).toHaveBeenCalledWith(42.5);
  });

  it.each([0, Infinity])('disables seeking while duration is unavailable (%s)', (duration) => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      currentTime: 0,
      duration,
    });
    render(<MiniPlayer />);
    const seek = screen.getByRole('slider', { name: 'Seek' });
    expect(seek).toBeDisabled();
    expect(seek).toHaveAttribute('aria-valuetext', '0:00 of 0:00');
  });

  it('capitalizes first letter of lowercase title when paused', () => {
    vi.mocked(AudioPlayerProvider.usePlayer).mockReturnValue({
      ...mockPlayer,
      isPlaying: false,
    });
    render(<MiniPlayer episodeTitle="quantum physics" />);
    expect(screen.getByText('Q')).toBeInTheDocument();
  });
});
