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

const sug = (over: any = {}) => ({
  id: 's1', status: 'pending', created_at: '2026-01-01T00:00:00Z',
  book_title: 'Brand New Book', author_name: 'Some Author', recommended_by: 'Reviewer A',
  reference_url: 'https://blog.example.com/post', matched_anchor_node_id: 'rev-a',
  triage_reason: null, triaged_at: null, applied_in_wave: null, resulting_edge_id: null, ...over,
});
let suggestions: any[] = [];

function setup(draftOverride: any = draft) {
  mockGet.mockImplementation(async (url: string) => {
    if (url.includes('/admin/datasets')) return { data: [draftOverride] };
    if (url.includes('/admin/suggestions')) return { data: { data: suggestions, total: suggestions.length } };
    return { data: {} };
  });
  mockPost.mockResolvedValue({ data: {} });
  mockPatch.mockResolvedValue({ data: {} });
  return render(<SWRConfig value={{ provider: () => new Map() }}><RecommendationsAdminClient /></SWRConfig>);
}

describe('RecommendationsAdminClient', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    suggestions = [sug()];
  });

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

  it('edits, saves and resets the suggestion intro text on the Suggestions tab', async () => {
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    const box = (await screen.findByLabelText('Suggestion dialog intro text')) as HTMLTextAreaElement;
    expect(box.value).toMatch(/^Found a new or updated recommendation/);
    fireEvent.change(box, { target: { value: 'Hello there' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save intro text' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/settings/recommendations', { updates: { 'recommendations.suggestion_intro': 'Hello there' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/settings/recommendations', { updates: { 'recommendations.suggestion_intro': '' } }));
  });

  it('shows the saved intro text when one exists', async () => {
    mockGet.mockImplementation(async (url: string) => (url.includes('settings-public') ? { data: { 'recommendations.suggestion_intro': 'Saved copy' } } : url.includes('/admin/suggestions') ? { data: { data: [], total: 0 } } : { data: [] }));
    render(<SWRConfig value={{ provider: () => new Map() }}><RecommendationsAdminClient /></SWRConfig>);
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    await waitFor(() => expect((screen.getByLabelText('Suggestion dialog intro text') as HTMLTextAreaElement).value).toBe('Saved copy'));
  });

  it('shows no reachability warning for a clean draft', async () => {
    setup({ ...draft, diff_vs_published: { ...draft.diff_vs_published, new_seed_ids: [], unreachable_node_ids: [], unreachable_count: 0, warnings: [] } });
    await screen.findByText(/\+2 nodes, -1 edges/);
    expect(screen.queryByText('Check before publishing')).toBeNull();
  });

  it('warns about new seeds and unreachable nodes before publishing', async () => {
    setup({
      ...draft,
      diff_vs_published: { ...draft.diff_vs_published, new_seed_ids: ['seed-new'], unreachable_node_ids: ['orphan-1', 'orphan-2'], unreachable_count: 2, removed_seed_ids: [], warnings: ['x'] },
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Check before publishing');
    expect(alert).toHaveTextContent('seed-new');
    expect(alert).toHaveTextContent('2 nodes not reachable from any seed');
    expect(alert).toHaveTextContent('orphan-1, orphan-2');
    expect(screen.getByRole('button', { name: 'Publish' })).toBeInTheDocument();
  });

  it('warns on new seeds alone', async () => {
    setup({ ...draft, diff_vs_published: { ...draft.diff_vs_published, new_seed_ids: ['s-x'], unreachable_node_ids: [], unreachable_count: 0 } });
    expect(await screen.findByRole('alert')).toHaveTextContent('s-x');
  });

  it('shows pointer suggestions with anchor badge, link and defaults to pending', async () => {
    suggestions = [sug({ triage_reason: 'Looks good', triaged_at: '2026-01-03T00:00:00Z', applied_in_wave: 4, resulting_edge_id: 'e-77', status: 'accepted' }), sug({ id: 's2', matched_anchor_node_id: null, book_title: 'Other' })];
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    expect(await screen.findByText('Brand New Book')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/recommendations/admin/suggestions?status=pending');
    expect(screen.getByText('anchor: rev-a')).toBeInTheDocument();
    expect(screen.getByText('no anchor match')).toBeInTheDocument();
    const link = screen.getAllByRole('link', { name: 'https://blog.example.com/post' })[0];
    expect(link).toHaveAttribute('href', 'https://blog.example.com/post');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText('Looks good')).toBeInTheDocument();
    expect(screen.getByText(/wave 4/)).toBeInTheDocument();
    expect(screen.getByText('e-77')).toBeInTheDocument();
  });

  it('does not make a non-https reference a link', async () => {
    suggestions = [sug({ reference_url: 'javascript:alert(1)' })];
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    await screen.findByText('Brand New Book');
    expect(screen.queryByRole('link', { name: /javascript/ })).toBeNull();
  });

  it('filters by status including all', async () => {
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    const filter = await screen.findByLabelText('Status filter');
    expect(Array.from((filter as HTMLSelectElement).options).map((o) => o.value)).toEqual(['pending', 'accepted', 'rejected', 'deferred', 'all']);
    fireEvent.change(filter, { target: { value: 'rejected' } });
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/recommendations/admin/suggestions?status=rejected'));
    fireEvent.change(filter, { target: { value: 'all' } });
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/recommendations/admin/suggestions'));
  });

  it('triages with a reason', async () => {
    jest.spyOn(window, 'prompt').mockReturnValue('  Already covered  ');
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    fireEvent.change(await screen.findByLabelText('Status for Brand New Book'), { target: { value: 'rejected' } });
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/recommendations/admin/suggestions/s1', { status: 'rejected', triage_reason: 'Already covered' }));
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
  });

  it('does nothing when the reason prompt is cancelled', async () => {
    jest.spyOn(window, 'prompt').mockReturnValue(null);
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    fireEvent.change(await screen.findByLabelText('Status for Brand New Book'), { target: { value: 'deferred' } });
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('puts a suggestion back to pending without a prompt', async () => {
    const prompt = jest.spyOn(window, 'prompt');
    suggestions = [sug({ status: 'deferred' })];
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    fireEvent.change(await screen.findByLabelText('Status for Brand New Book'), { target: { value: 'pending' } });
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/recommendations/admin/suggestions/s1', { status: 'pending' }));
    expect(prompt).not.toHaveBeenCalled();
  });

  it('still renders legacy rows and their own status', async () => {
    suggestions = [{ id: 'old', status: 'applied', created_at: '2025-01-01T00:00:00Z', node_id: 'a', node_name: 'Author A', suggested_url: 'https://old.example/x', note: 'old note', book_title: null, author_name: null, recommended_by: null, reference_url: null, matched_anchor_node_id: null, triage_reason: null, triaged_at: null, applied_in_wave: null, resulting_edge_id: null }];
    setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions' }));
    expect(await screen.findByText('Author A')).toBeInTheDocument();
    expect(screen.getByText('old note')).toBeInTheDocument();
    expect((screen.getByLabelText('Status for Author A') as HTMLSelectElement).value).toBe('applied');
  });
});

describe('dataset versioning in the datasets table', () => {
  const row = (over: any = {}) => ({ ...draft, label: 'wave 9', graph_revision: 7, base_revision: 7, base_status: 'current', summary: null, ...over });
  const load = (rows: any[]) => {
    mockGet.mockImplementation(async (url: string) => (url.includes('/admin/datasets') ? { data: rows } : { data: {} }));
    mockPost.mockResolvedValue({ data: {} });
    return render(<SWRConfig value={{ provider: () => new Map() }}><RecommendationsAdminClient /></SWRConfig>);
  };

  it('shows label, short id, base -> live revisions and the summary, and names the draft in the confirm dialog', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    load([row({ id: 'abcdef12-0000', label: 'Chang Terhune prune', base_revision: 5, graph_revision: 7, base_status: 'stale_soft', summary: 'drops 4 nodes' })]);
    expect(await screen.findByText('Chang Terhune prune')).toBeInTheDocument();
    expect(screen.getByText('abcdef12')).toBeInTheDocument();
    expect(screen.getByText(/base r5 → live r7/)).toBeInTheDocument();
    expect(screen.getByText(/needs acknowledgement/)).toBeInTheDocument();
    expect(screen.getByText('drops 4 nodes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('"Chang Terhune prune" (abcdef12)'));
    expect(confirm.mock.calls[0][0]).not.toMatch(/Publish wave/);
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/recommendations/admin/datasets/abcdef12-0000/publish'));
  });

  it('names the draft in the delete dialog, and falls back to "wave N" for older rows without a label', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    load([row({ id: '99999999-aaaa', label: null, base_revision: null, base_status: 'unknown' })]);
    expect(await screen.findByText(/base unknown/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(confirm).toHaveBeenCalledWith('Delete the draft "wave 3" (99999999)?');
  });

  it('warns about twin drafts when more than one is open, and not for a single draft', async () => {
    const { unmount } = load([row({ id: 'aaaaaaaa-1' })]);
    await screen.findByText('aaaaaaaa');
    expect(screen.queryByText(/possible twins/)).not.toBeInTheDocument();
    unmount();
    load([row({ id: 'aaaaaaaa-1', label: 'one' }), row({ id: 'bbbbbbbb-2', label: 'two' })]);
    expect(await screen.findByText('2 open drafts: possible twins')).toBeInTheDocument();
  });

  it('collapses superseded drafts behind a toggle and gives them no publish or delete button', async () => {
    load([row({ id: 'aaaaaaaa-1', label: 'newer' }), row({ id: 'cccccccc-3', label: 'older twin', status: 'superseded' })]);
    await screen.findByText('newer');
    expect(screen.queryByText('older twin')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 superseded draft' }));
    expect(screen.getByText('older twin')).toBeInTheDocument();
    expect(screen.getByText(/kept for its rehearsal record/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Publish' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Hide 1 superseded draft' }));
    expect(screen.queryByText('older twin')).not.toBeInTheDocument();
  });

  it('disables Publish for a hard-stale draft (another dataset was published since its base)', async () => {
    load([row({ base_revision: 2, base_status: 'stale_hard' })]);
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(screen.getByText(/cannot be published/)).toBeInTheDocument();
  });

  it('shows the server-assigned wave and published revision for the live dataset', async () => {
    load([row({ id: 'dddddddd-4', status: 'published', wave: 12, label: 'wave 9', published_revision: 8, base_revision: null, base_status: null, published_at: '2026-12-01T00:00:00Z' })]);
    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(screen.getByText('published at r8')).toBeInTheDocument();
  });
});

describe('RecommendationsAdminClient graph tools (Phase 32 PR 0)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reviews a plan, saves decisions, and rehearses without publishing', async () => {
    const summary = { created: 1, updated: 0, renamed: 0, reactivated: 0, archived: 0, merged: 0, edges_added: 2, edges_updated: 0, edges_retired: 0, identifiers_added: 0, shortlist_changed: 0 };
    mockGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/plan')) return { data: { dataset_id: draft.id, import_plan: { version: 1, nodes: {}, ack: { merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false }, saved_at: null, saved_by: null }, apply_plan: { blocking: true, blocking_items: [{ code: 'slug_collision', slug: 'old-book', options: ['reactivate', 'new_work_rename'] }], warnings: [], summary } } };
      if (url.includes('/admin/datasets')) return { data: [{ ...draft, plan_summary: summary, plan_blocking: true, plan_confirmed: false }] };
      return { data: {} };
    });
    mockPost.mockImplementation(async (url: string) => {
      if (url.endsWith('/resolve')) return { data: { import_plan: { version: 1, nodes: {}, ack: { merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false }, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'u1' }, apply_plan: { blocking: false, blocking_items: [], warnings: [], summary } } };
      if (url.endsWith('/rehearse')) return { data: { rehearsal: { counts: summary, roundtrip_equal: true } } };
      return { data: {} };
    });
    render(<SWRConfig value={{ provider: () => new Map() }}><RecommendationsAdminClient /></SWRConfig>);
    fireEvent.click(await screen.findByText('Review plan'));
    expect(await screen.findByText(/slug collision/i)).toBeInTheDocument();
    const rehearseBtn = screen.getByRole('button', { name: 'Rehearse' });
    expect(rehearseBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Decision for old-book'), { target: { value: 'reactivate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    await waitFor(() => expect(rehearseBtn).not.toBeDisabled());
    fireEvent.click(rehearseBtn);
    expect(await screen.findByText(/round-trip matches/)).toBeInTheDocument();
    expect(mockPost.mock.calls.some(([u]: unknown[]) => String(u).endsWith('/publish'))).toBe(false);
  });

  it('lists nodes and shows the irreversible merge warning', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/admin/nodes/n1')) return { data: { id: 'n1', slug: 'book-a', kind: 'book', name: 'Book A', status: 'active', reader_count: 0, identifiers: [], slug_aliases: [] } };
      if (url.includes('/admin/nodes')) return { data: { data: [{ id: 'n1', slug: 'book-a', kind: 'book', name: 'Book A', status: 'active', reader_count: 0 }], total: 1 } };
      return { data: [] };
    });
    render(<SWRConfig value={{ provider: () => new Map() }}><RecommendationsAdminClient /></SWRConfig>);
    fireEvent.click(screen.getByRole('tab', { name: 'Nodes' }));
    fireEvent.click(await screen.findByText('Open'));
    expect(await screen.findByText(/cannot be undone in this version/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge' })).toBeDisabled();
  });

  it('shows graph health with verify results and the source flag', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/graph/verify')) return { data: { ok: false, counts: { nodes_active: 5, edges_active: 7, seeds: 1 }, blocking_items: 0, defaulted_decisions: 0, rehearsal: { recorded: false, kind: null, at: null } } };
      if (url.includes('/admin/flags')) return { data: { graph_source: 'dataset' } };
      return { data: [] };
    });
    render(<SWRConfig value={{ provider: () => new Map() }}><RecommendationsAdminClient /></SWRConfig>);
    fireEvent.click(screen.getByRole('tab', { name: 'Graph health' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    expect(await screen.findByText(/Verify: not ready/)).toBeInTheDocument();
    expect(screen.getByText(/none recorded since the last backfill/)).toBeInTheDocument();
    expect(await screen.findByText('dataset')).toBeInTheDocument();
  });
});
