import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { SingAlongAdminClient } from '@/app/admin/sing-along/SingAlongAdminClient';

const mockGet = jest.fn();
const mockPatch = jest.fn();
const mockDelete = jest.fn();
jest.mock('@/lib/adminApi', () => ({
  __esModule: true,
  default: { get: (...a: unknown[]) => mockGet(...a), patch: (...a: unknown[]) => mockPatch(...a), delete: (...a: unknown[]) => mockDelete(...a), post: jest.fn() },
}));

const song = (over: any = {}) => ({
  id: 's1', slug: 'silent-night', title: 'Silent Night', subtitle: 'Stille Nacht', attribution: 'Words: Mohr', key_signature: 'B♭ major',
  time_signature: '6/8', default_bpm: 69, status: 'published', display_order: 1, tags: [{ id: 't1', name: 'Christmas', slug: 'christmas' }], ...over,
});
let songs: any[] = [];

function setup() {
  mockGet.mockImplementation(async (url: string) => {
    if (url.includes('page-info')) return { data: { id: 'pg', path: '/sing-along', status: 'published', visibility: 'public' } };
    return { data: { songs } };
  });
  mockPatch.mockResolvedValue({ data: {} });
  mockDelete.mockResolvedValue({ data: {} });
  return render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><SingAlongAdminClient /></SWRConfig>);
}

describe('SingAlongAdminClient', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    songs = [song(), song({ id: 's2', slug: 'new-carol', title: 'New Carol', subtitle: null, status: 'draft', display_order: 7, default_bpm: 100, tags: [] })];
    jest.spyOn(window, 'confirm').mockReturnValue(true);
  });

  it('lists drafts and published songs with status, tags, order, bpm and key/meter', async () => {
    setup();
    const row = (await screen.findByText('Silent Night')).closest('tr') as HTMLElement;
    expect(within(row).getByText('published')).toBeInTheDocument();
    expect(within(row).getByText('Christmas')).toBeInTheDocument();
    expect(within(row).getByText('69')).toBeInTheDocument();
    expect(within(row).getByText('B♭ major · 6/8')).toBeInTheDocument();
    const draft = screen.getByText('New Carol').closest('tr') as HTMLElement;
    expect(within(draft).getByText('draft')).toBeInTheDocument();
    expect(within(draft).getByText('7')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: '/sing-along' })).toHaveAttribute('href', '/sing-along');
  });

  it('publishes a draft after confirmation', async () => {
    setup();
    const draft = (await screen.findByText('New Carol')).closest('tr') as HTMLElement;
    fireEvent.click(within(draft).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/admin/sing-along/songs/s2/status', { status: 'published' }));
    expect(window.confirm).toHaveBeenCalled();
    expect(await screen.findByText('Published "New Carol".')).toBeInTheDocument();
  });

  it('does not publish when the confirmation is declined', async () => {
    (window.confirm as jest.Mock).mockReturnValue(false);
    setup();
    const draft = (await screen.findByText('New Carol')).closest('tr') as HTMLElement;
    fireEvent.click(within(draft).getByRole('button', { name: 'Publish' }));
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('unpublishes a live song back to draft', async () => {
    setup();
    const row = (await screen.findByText('Silent Night')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Unpublish' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/admin/sing-along/songs/s1/status', { status: 'draft' }));
    expect(await screen.findByText(/Unpublished "Silent Night"/)).toBeInTheDocument();
  });

  it('edits metadata, display order and tags', async () => {
    setup();
    const row = (await screen.findByText('Silent Night')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('form', { name: 'Edit Silent Night' });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Silent Night (Gruber)' } });
    fireEvent.change(within(form).getByLabelText('Display order'), { target: { value: '3' } });
    fireEvent.change(within(form).getByLabelText(/Tags/), { target: { value: 'Christmas, Folk' } });
    fireEvent.change(within(form).getByLabelText('Subtitle'), { target: { value: '' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith('/admin/sing-along/songs/s1', {
        title: 'Silent Night (Gruber)',
        subtitle: null,
        attribution: 'Words: Mohr',
        display_order: 3,
        tags: ['Christmas', 'Folk'],
      }),
    );
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit Silent Night' })).toBeNull());
  });

  it('will not save an empty title', async () => {
    setup();
    fireEvent.click(within((await screen.findByText('Silent Night')).closest('tr') as HTMLElement).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('form', { name: 'Edit Silent Night' });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: '  ' } });
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('soft-deletes after confirmation and reports server errors', async () => {
    setup();
    const row = (await screen.findByText('New Carol')).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('/admin/sing-along/songs/s2'));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('New Carol'));

    mockPatch.mockRejectedValue({ response: { data: { message: 'Nope' } }, isAxiosError: true });
    fireEvent.click(within((await screen.findByText('Silent Night')).closest('tr') as HTMLElement).getByRole('button', { name: 'Unpublish' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    songs = [];
    setup();
    expect(await screen.findByText('No songs yet.')).toBeInTheDocument();
  });
});
