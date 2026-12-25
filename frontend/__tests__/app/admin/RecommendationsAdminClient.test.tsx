import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { RecommendationsAdminClient } from '@/app/admin/recommendations/RecommendationsAdminClient';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();
jest.mock('@/lib/adminApi', () => ({
  __esModule: true,
  default: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a), patch: (...a: unknown[]) => mockPatch(...a), delete: jest.fn() },
}));

const draft = { id: 'd1', wave: 3, status: 'draft', generated_at: '2026-01-01', published_at: null, created_at: '2026-01-02T00:00:00Z', stats: { nodes: 10, edges: 20 }, diff_vs_published: { node_delta: 2, edge_delta: -1, nodes_added: 3, nodes_removed: 1 } };

function setup() {
  mockGet.mockImplementation(async (url: string) => {
    if (url.includes('/admin/datasets')) return { data: [draft] };
    if (url.includes('/admin/suggestions')) return { data: { data: [{ id: 's1', node_id: 'a', node_name: 'Author A', suggested_url: null, note: 'hello', status: 'new', created_at: '2026-01-01T00:00:00Z' }], total: 1 } };
    return { data: {} };
  });
  mockPost.mockResolvedValue({ data: {} });
  mockPatch.mockResolvedValue({ data: {} });
  return render(<SWRConfig value={{ provider: () => new Map() }}><RecommendationsAdminClient /></SWRConfig>);
}

describe('RecommendationsAdminClient', () => {
  beforeEach(() => jest.clearAllMocks());

  it('lists drafts with their diff and publishes after confirmation', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    setup();
    expect(await screen.findByText(/\+2 nodes, -1 edges/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/publish'));
  });

  it('does not publish when the confirmation is declined', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(false);
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('rejects invalid pasted JSON without calling the API', async () => {
    setup();
    await screen.findByText('Wave'.length ? '3' : '');
    fireEvent.change(screen.getByLabelText('Dataset JSON'), { target: { value: '{nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
    expect(screen.getByRole('alert')).toHaveTextContent('not valid JSON');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('saves the seven callout settings', async () => {
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Callouts' }));
    fireEvent.change(await screen.findByLabelText('Support heading'), { target: { value: 'Back us' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save callouts' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalled());
    const [url, body] = mockPatch.mock.calls[0];
    expect(url).toBe('/settings/recommendations');
    expect(Object.keys(body.updates)).toHaveLength(7);
    expect(body.updates['recommendations.support_heading']).toBe('Back us');
  });

  it('updates a suggestion status', async () => {
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    fireEvent.change(await screen.findByLabelText('Status for Author A'), { target: { value: 'applied' } });
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/recommendations/admin/suggestions/s1', { status: 'applied' }));
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
  });
});
