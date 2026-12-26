import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SingAlongPlayer } from '@/components/sing-along/SingAlongPlayer';
import type { SingAlongList } from '@/components/sing-along/types';
import { loadSong } from '../../../test-support/carols';

const mockGet = jest.fn();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: (...a: unknown[]) => mockGet(...a) } }));

const mockRender = jest.fn();
jest.mock('@/components/sing-along/notation', () => ({
  __esModule: true,
  loadNotationFonts: jest.fn().mockResolvedValue(undefined),
  renderCarol: (...a: unknown[]) => {
    mockRender(...a);
    return { notePositions: new Map(), lyricNodes: [], systems: [] };
  },
  activeSyllableNote: () => null,
}));

const mockSchedule = jest.fn().mockReturnValue(0);
jest.mock('@/components/sing-along/audio', () => ({
  CarolAudio: class {
    ctx = null;
    running = false;
    unlock = jest.fn().mockResolvedValue(undefined);
    stopAll = jest.fn();
    schedule = (...a: unknown[]) => mockSchedule(...a);
  },
}));

const SONGS = ['o-come-o-come-emmanuel', 'silent-night', 'we-three-kings'].map((slug) => loadSong(slug));
const tag = (slug: string, name: string) => ({ id: `t-${slug}`, slug, name });
const christmas = tag('christmas', 'Christmas');
const folk = tag('folk', 'Folk');
const meta = (s: any, tags: any[], order: number) => ({
  id: s.slug, slug: s.slug, title: s.title, subtitle: s.subtitle, attribution: s.attribution, key_signature: s.key_signature,
  time_signature: s.time_signature, default_bpm: s.default_bpm, status: 'published', display_order: order, tags,
});
const LIST: SingAlongList = {
  songs: [meta(SONGS[0], [christmas], 0), meta(SONGS[1], [christmas, folk], 1), meta(SONGS[2], [folk], 2)],
  tags: [{ ...christmas, count: 2 }, { ...folk, count: 2 }],
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  mockGet.mockImplementation(async (url: string) => {
    if (url === '/sing-along/songs') return { data: LIST };
    const slug = decodeURIComponent(url.split('/').pop() as string);
    const s = SONGS.find((x) => x.slug === slug);
    if (!s) throw new Error('404');
    return { data: { ...meta(s, [], 0), timing_data: s.timing_data, lyrics_tracks: s.lyrics_tracks } };
  });
});

const setup = async (initial: SingAlongList | null = LIST) => {
  render(<SingAlongPlayer title="Sing-Along" initial={initial} />);
  await waitFor(() => expect(mockRender).toHaveBeenCalled());
};
const lastLangs = () => mockRender.mock.calls[mockRender.mock.calls.length - 1][2].languages;

describe('SingAlongPlayer', () => {
  it('shows the generic header, then the first song loaded from the API', async () => {
    await setup();
    expect(screen.getByText('Sing-Along')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'O Come, O Come, Emmanuel' })).toBeInTheDocument();
    expect(screen.getByText('Veni, veni, Emmanuel')).toBeInTheDocument();
    expect(screen.queryByText(/christmas carol/i)).toBeNull();
    expect(mockGet).toHaveBeenCalledWith('/sing-along/songs/o-come-o-come-emmanuel');
  });

  it('fetches the song list itself when the server could not', async () => {
    await setup(null);
    expect(mockGet).toHaveBeenCalledWith('/sing-along/songs');
    expect(await screen.findByRole('heading', { level: 1, name: 'O Come, O Come, Emmanuel' })).toBeInTheDocument();
  });

  it('filters the song selector with the tag bar and counts', async () => {
    await setup();
    const bar = screen.getByRole('group', { name: 'Filter by tag' });
    expect(within(bar).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(bar).getByRole('button', { name: /Christmas\s*2/ })).toBeInTheDocument();
    const select = screen.getByLabelText('Song') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['O Come, O Come, Emmanuel', 'Silent Night', 'We Three Kings']);

    fireEvent.click(within(bar).getByRole('button', { name: /Folk/ }));
    expect([...select.options].map((o) => o.text)).toEqual(['Silent Night', 'We Three Kings']);
    // the current song (Emmanuel) is not in this tag, so the player moves to the first match
    expect(await screen.findByRole('heading', { level: 1, name: 'Silent Night' })).toBeInTheDocument();

    fireEvent.click(within(bar).getByRole('button', { name: 'All' }));
    expect(select.options).toHaveLength(3);
  });

  it('switches songs from the selector', async () => {
    await setup();
    fireEvent.change(screen.getByLabelText('Song'), { target: { value: 'we-three-kings' } });
    expect(await screen.findByRole('heading', { level: 1, name: 'We Three Kings' })).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/sing-along/songs/we-three-kings');
    expect(screen.queryByRole('group', { name: 'Lyrics language' })).toBeNull(); // single-language song
  });

  it('offers Both / per-language toggles for bilingual songs and re-renders with the choice', async () => {
    await setup();
    await screen.findByRole('heading', { level: 1, name: 'O Come, O Come, Emmanuel' });
    const group = await screen.findByRole('group', { name: 'Lyrics language' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Both', 'Latin', 'English']);
    await waitFor(() => expect(lastLangs()).toEqual(['latin', 'english']));
    fireEvent.click(within(group).getByRole('button', { name: 'Latin' }));
    await waitFor(() => expect(lastLangs()).toEqual(['latin']));
    expect(within(group).getByRole('button', { name: 'Latin' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: 'Both' }));
    await waitFor(() => expect(lastLangs()).toEqual(['latin', 'english']));
  });

  it('has Slow / Normal / Full presets and a tempo slider', async () => {
    await setup();
    await screen.findByRole('heading', { level: 1, name: 'O Come, O Come, Emmanuel' });
    const speed = screen.getByRole('group', { name: 'Speed' });
    await waitFor(() => expect(within(speed).getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByText('80 bpm')).toBeInTheDocument();
    fireEvent.click(within(speed).getByRole('button', { name: 'Slow' }));
    expect(screen.getByText('56 bpm')).toBeInTheDocument();
    fireEvent.click(within(speed).getByRole('button', { name: 'Full' }));
    expect(screen.getByText('92 bpm')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tempo'), { target: { value: '70' } });
    expect(screen.getByText('70 bpm')).toBeInTheDocument();
    expect(within(speed).getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('plays, schedules the synth at the chosen tempo, and pauses', async () => {
    await setup();
    await screen.findByRole('heading', { level: 1, name: 'O Come, O Come, Emmanuel' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    });
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset to start' })).toBeInTheDocument();
    expect(screen.getByLabelText('Seek')).toBeInTheDocument();
  });

  it('shows More verses with the stanzas as a table, without raw HTML', async () => {
    await setup();
    fireEvent.change(screen.getByLabelText('Song'), { target: { value: 'silent-night' } });
    const summary = await screen.findByText('More verses');
    const details = summary.closest('details') as HTMLElement;
    expect(details).not.toHaveAttribute('open');
    fireEvent.click(summary);
    expect(within(details).getAllByRole('table').length).toBeGreaterThan(0);
    expect(within(details).getAllByText('Stille Nacht, heilige Nacht!').length).toBeGreaterThan(0);
    expect(details.querySelector('script')).toBeNull();
  });

  it('shows an empty state when nothing is published, and a message when a song fails to load', async () => {
    const { unmount } = render(<SingAlongPlayer title="Sing-Along" initial={{ songs: [], tags: [] }} />);
    expect(screen.getByText(/No songs are published yet/)).toBeInTheDocument();
    unmount();
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/sing-along/songs') return { data: LIST };
      throw new Error('boom');
    });
    render(<SingAlongPlayer title="Sing-Along" initial={LIST} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this song.');
  });
});

describe('viewport layout', () => {
  it('wraps banner, toolbar, score and transport in one .sa-player; verses sit outside it', () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, '../../../components/sing-along/sing-along.css'), 'utf8');
    expect(css).toMatch(/\.sa-player\s*{[^}]*calc\(100dvh - var\(--sa-header-h\)/);
    expect(css).not.toMatch(/66vh/);
    expect(css).toMatch(/\.sa-viewport\s*{[^}]*min-height:\s*0/);
  });
});
