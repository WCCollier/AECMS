import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig, useSWRConfig } from 'swr';
import { useState } from 'react';
import { RecommendationsAdminClient } from '@/app/admin/recommendations/RecommendationsAdminClient';
import { Nodes, PlanPanel, TombstoneDiffView } from '@/app/admin/recommendations/GraphTools';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();
jest.mock('@/lib/adminApi', () => ({
  __esModule: true,
  default: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a), patch: (...a: unknown[]) => mockPatch(...a), put: jest.fn(), delete: jest.fn() },
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  getErrorMessage: (e: any) => e?.response?.data?.message || e?.message || 'An error occurred',
}));

const wrap = (ui: React.ReactElement, provider: () => Map<any, any> = () => new Map()) => render(<SWRConfig value={{ provider, dedupingInterval: 0 }}>{ui}</SWRConfig>);
const summary = (o: Record<string, number> = {}) => ({
  created: 0, updated: 0, renamed: 0, reactivated: 0, archived: 0, merged: 0, edges_added: 0, edges_updated: 0, edges_retired: 0, identifiers_added: 0, shortlist_changed: 0, ...o,
});
const unsaved = { version: 1, nodes: {}, ack: { merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false }, saved_at: null, saved_by: null };
const tombs = (o: any = {}) => ({
  nodes_reactivated: [], nodes_archived: [], merged_resolved: [], edges_reactivated: [], edges_retired: [],
  totals: { nodes_reactivated: 0, nodes_archived: 0, merged_resolved: 0, edges_reactivated: 0, edges_retired: 0, ...(o.totals ?? {}) }, ...o,
});
const planResponse = (id: string, over: any = {}, apply: any = {}) => ({
  dataset_id: id,
  import_plan: unsaved,
  apply_plan: { blocking: false, blocking_items: [], warnings: [], summary: summary({ created: 1 }), tombstones: tombs(), ...apply },
  ...over,
});
const planUrl = (id: string) => `/recommendations/admin/datasets/${id}/plan`;
const serve = (map: Record<string, any>) =>
  mockGet.mockImplementation(async (url: string) => {
    if (url in map) return { data: typeof map[url] === 'function' ? map[url]() : map[url] };
    throw new Error(`unmocked ${url}`);
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.restoreAllMocks();
});

describe('Restore (datasets table)', () => {
  const base = { wave: 5, generated_at: '2026-01-01', published_at: null, created_at: '2026-01-02T00:00:00Z', stats: { nodes: 4, edges: 3 }, diff_vs_published: null, graph_revision: 9 };
  const archived = { ...base, id: 'aaaaaaaa-1111', label: 'Chang Terhune prune', status: 'archived', published_revision: 4 };
  const live = { ...base, id: 'bbbbbbbb-2222', label: 'wave 6', status: 'published', published_revision: 8, published_at: '2026-12-01T00:00:00Z' };
  const open = (rows: any[]) => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/admin/datasets') && !url.includes('/plan')) return { data: rows };
      if (url.includes('/plan')) return { data: planResponse('cccccccc-3333', { lineage: { restores_dataset_id: 'aaaaaaaa-1111', restores_revision: 4 } }) };
      return { data: {} };
    });
    return wrap(<RecommendationsAdminClient />);
  };

  it('offers Restore only on archived datasets', async () => {
    open([archived, live, { ...base, id: 'dddddddd-4444', status: 'draft', label: 'd', base_status: 'current' }, { ...base, id: 'eeeeeeee-5555', status: 'superseded', label: 's' }]);
    await screen.findByText('Chang Terhune prune');
    expect(screen.getAllByRole('button', { name: 'Restore' })).toHaveLength(1);
    const row = screen.getByText('Chang Terhune prune').closest('tr')!;
    expect(within(row).getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument(); // an archived row is never published
  });

  it('confirms by naming the dataset, says what it does and cannot undo, posts, then opens the new draft\'s plan', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const restored = { ...base, id: 'cccccccc-3333', label: 'restore of Chang Terhune prune', status: 'draft', base_revision: 9, base_status: 'current', restores_dataset_id: 'aaaaaaaa-1111', restores_revision: 4, plan_summary: summary({ archived: 1 }) };
    let rows: any[] = [archived, live];
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/plan')) return { data: planResponse('cccccccc-3333', { lineage: { restores_dataset_id: 'aaaaaaaa-1111', restores_revision: 4 } }) };
      if (url.includes('/admin/datasets')) return { data: rows };
      return { data: {} };
    });
    mockPost.mockImplementation(async () => {
      rows = [restored, archived, live];
      return { data: { id: 'cccccccc-3333', deduplicated: false } };
    });
    wrap(<RecommendationsAdminClient />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    const text = confirm.mock.calls[0][0] as string;
    expect(text).toContain('"Chang Terhune prune" (aaaaaaaa)');
    expect(text).toMatch(/NEW draft/);
    expect(text).toMatch(/Merges made since then are NOT undone/);
    expect(text).toMatch(/stays archived/);
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/recommendations/admin/datasets/aaaaaaaa-1111/restore'));
    expect(await screen.findByText(/Restore draft created/)).toBeInTheDocument();
    // the new draft's plan opened, with lineage on both the plan and the table rows
    expect(await screen.findByLabelText('Apply plan')).toBeInTheDocument();
    expect(await screen.findByTestId('restore-lineage')).toHaveTextContent('restores dataset aaaaaaaa (published at r4)');
    expect(screen.getByTestId('lineage-source')).toHaveTextContent('Restores "Chang Terhune prune" (aaaaaaaa) · published at r4');
    expect(screen.getByTestId('lineage-restored-into')).toHaveTextContent('Restored as "restore of Chang Terhune prune" (cccccccc) (draft)');
    expect(mockPost).not.toHaveBeenCalledWith(expect.stringContaining('/publish'));
  });

  it('does nothing when the confirmation is declined', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(false);
    open([archived, live]);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('reports an existing restore draft instead of a duplicate, and shows server errors', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    open([archived, live]);
    mockPost.mockResolvedValueOnce({ data: { id: 'cccccccc-3333', deduplicated: true } });
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(await screen.findByText(/restore draft for this dataset already exists/)).toBeInTheDocument();
    mockPost.mockRejectedValueOnce({ response: { data: { message: 'This is the live dataset; there is nothing to restore.' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nothing to restore');
  });

  it('shows the lineage of a published restore in the history (source dataset known from the list)', async () => {
    open([{ ...live, restores_dataset_id: 'aaaaaaaa-1111', restores_revision: 4 }, archived]);
    expect(await screen.findByTestId('lineage-source')).toHaveTextContent('Restores "Chang Terhune prune" (aaaaaaaa) · published at r4');
  });

  it('falls back to the short id when the source row is not in the list', async () => {
    open([{ ...live, restores_dataset_id: 'ffffffff-9999', restores_revision: null }]);
    expect(await screen.findByTestId('lineage-source')).toHaveTextContent('Restores ffffffff');
  });
});

describe('PlanPanel: stale-aware archive guard', () => {
  const item = (o: any = {}) => ({ code: 'mass_archive', archive_count: 9, threshold: 5, threshold_applied: 'stale', standard_threshold: 20, stale_threshold: 5, base_status: 'unknown', large: true, sample: ['b-1'], options: ['ack.mass_archive'], ...o });

  it('shows the applicable (lowered) threshold, why, and the count in the checkbox', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [item()] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Large share of the graph: 9 nodes would be archived (the limit is 5, lowered from 20 because this draft's base is unknown)");
    expect(screen.getByTestId('archive-threshold')).toHaveTextContent('a warning applies above 5 nodes (lowered from 20: base unknown)');
    expect(screen.getByRole('checkbox', { name: 'I confirm that 9 nodes will be archived (a large share of the graph)' })).toBeInTheDocument();
  });

  it('shows the standard threshold for a current base, and names a stale_soft base', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [item({ threshold: 20, threshold_applied: 'standard', large: false, archive_count: 3, base_status: 'current' })] }) });
    const { unmount } = wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByTestId('archive-threshold')).toHaveTextContent('above 20 nodes (standard)');
    expect(screen.queryByText(/Large share/)).not.toBeInTheDocument();
    unmount();
    serve({ [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [item({ base_status: 'stale_soft' })] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByTestId('archive-threshold')).toHaveTextContent('lowered from 20: base stale soft');
  });

  it('saves the confirmed COUNT with the acknowledgement, and clears it when the box is unchecked', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [item()] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    const box = await screen.findByRole('checkbox', { name: /I confirm that 9 nodes/ });
    fireEvent.click(box);
    // the server still blocks (e.g. another item), so the confirmation box stays on screen
    mockPost.mockResolvedValue({ data: { import_plan: { ...unsaved, saved_at: 'x', saved_by: 'u' }, apply_plan: planResponse('d1', {}, { blocking: true, blocking_items: [item()] }).apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/resolve', { import_plan: expect.objectContaining({ ack: expect.objectContaining({ mass_archive: true, archive_count: 9 }) }) }));
    await screen.findByText(/Decisions saved/);
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm that 9 nodes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    expect(mockPost.mock.calls[1][1].import_plan.ack).toEqual(expect.objectContaining({ mass_archive: false }));
    expect(mockPost.mock.calls[1][1].import_plan.ack).not.toHaveProperty('archive_count');
  });

  it('tells the operator when a saved confirmation no longer matches the archive', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [item({ reason: 'count_mismatch' })] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByText(/does not match this archive \(9 nodes\)/)).toBeInTheDocument();
  });

  it('the legacy "unknown base" note mentions the lowered threshold', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', { base: { base_revision: null, graph_revision: 5, last_publish_revision: 3, base_status: 'unknown' } }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByText(/archive warning threshold is lowered/)).toBeInTheDocument();
  });
});

describe('PlanPanel: tombstone diff', () => {
  it('lists reactivated and archived nodes, merged resolutions and retired / reactivated edges, with counts beyond the cap', async () => {
    const t = tombs({
      nodes_reactivated: [{ uid: 'u1', slug: 'book-d', name: 'Book D' }],
      nodes_archived: [{ uid: 'u2', slug: 'book-e', name: 'book-e' }],
      merged_resolved: [{ slug: 'book-dup', via: 'alias', survivor: { uid: 'u3', slug: 'book-c', name: 'Book C' } }, { slug: 'renamed', via: 'uid', loser: { uid: 'u4', slug: 'x~merged-1', name: 'X' }, survivor: { uid: 'u3', slug: 'book-c', name: 'Book C' } }],
      edges_reactivated: [{ id: 'g1', public_id: 'e3', from: 'rev-a', to: 'book-d', relation: 'recommends' }],
      edges_retired: [{ id: 'g2', public_id: 'x-book-e', from: 'rev-a', to: 'book-e', relation: 'recommends' }],
      totals: { nodes_reactivated: 1, nodes_archived: 130, merged_resolved: 2, edges_reactivated: 1, edges_retired: 1 },
    });
    serve({ [planUrl('d1')]: planResponse('d1', {}, { tombstones: t }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    const box = await screen.findByLabelText('Archived, merged and retired rows');
    expect(box).toHaveTextContent('Archived nodes that would be reactivated (1): book-d (Book D)');
    expect(box).toHaveTextContent('Active nodes that would be archived (130): book-e, … and 129 more');
    expect(box).toHaveTextContent('Incoming nodes that resolve to merged nodes (2): book-dup → book-c (Book C), renamed → book-c (Book C) (by uid)');
    expect(box).toHaveTextContent('Retired edges that would be reactivated (1): e3: rev-a → book-d');
    expect(box).toHaveTextContent('Edges that would be retired (1): x-book-e: rev-a → book-e');
    expect(box).toHaveTextContent('Merges are permanent');
  });

  it('says so when nothing is touched, and renders nothing for an older server without the field', () => {
    const { container, rerender } = render(<TombstoneDiffView t={tombs()} />);
    expect(container).toHaveTextContent('reactivates, archives, retires or resolves nothing');
    rerender(<TombstoneDiffView t={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('PlanPanel: field conflicts', () => {
  const view = (field: string, o: any = {}) => ({
    slug: 'book-c', uid: 'u1', name: 'Book C', field, admin_value: field === 'tone' ? 'wry' : 'admin words', incoming_value: field === 'tone' ? null : 'dataset words',
    admin_hash: `a-${field}`, incoming_hash: `i-${field}`, choice: null, decision_stale: false, edited_at: null, revision: 12, ...o,
  });
  const conflict = { code: 'field_conflict', slug: 'book-c', uid: 'u1', name: 'Book C', options: ['keep_admin', 'accept_incoming'], fields: [view('public_note'), view('tone')] };
  const withViews = (views: any[], blocking_items: any[] = [conflict]) => ({ blocking: blocking_items.length > 0, blocking_items, field_conflicts: views });
  const dec = (field: string, choice: string, o: any = {}) => ({ choice, admin_hash: `a-${field}`, incoming_hash: `i-${field}`, ...o });

  it('shows both values and saves the per-field choice with the hashes of the values shown', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', {}, withViews([view('public_note'), view('tone')])) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByText('admin words')).toBeInTheDocument();
    expect(screen.getByText('dataset words')).toBeInTheDocument();
    expect(screen.getByText('(empty)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Decision for book-c public_note'), { target: { value: 'keep_admin' } });
    fireEvent.change(screen.getByLabelText('Decision for book-c tone'), { target: { value: 'accept_incoming' } });
    mockPost.mockResolvedValue({ data: { import_plan: { ...unsaved, saved_at: 'x', saved_by: 'u' }, apply_plan: planResponse('d1').apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/resolve', {
      import_plan: expect.objectContaining({ nodes: { 'book-c': { field_conflicts: { public_note: dec('public_note', 'keep_admin'), tone: dec('tone', 'accept_incoming') } } } }),
    }));
  });

  it('un-choosing a field removes it from the saved decisions', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', {}, withViews([view('public_note')])) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    const sel = await screen.findByLabelText('Decision for book-c public_note');
    fireEvent.change(sel, { target: { value: 'keep_admin' } });
    fireEvent.change(sel, { target: { value: '' } });
    mockPost.mockResolvedValue({ data: { import_plan: unsaved, apply_plan: planResponse('d1').apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    expect(mockPost.mock.calls[0][1].import_plan.nodes).toEqual({ 'book-c': {} });
  });

  it('hydrates saved field decisions', async () => {
    const saved = { ...unsaved, nodes: { 'book-c': { field_conflicts: { public_note: dec('public_note', 'accept_incoming') } } }, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'u' };
    serve({ [planUrl('d1')]: planResponse('d1', { import_plan: saved }, withViews([view('public_note', { choice: 'accept_incoming' }), view('tone')])) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByLabelText('Decision for book-c public_note')).toHaveValue('accept_incoming');
    expect(screen.getByLabelText('Decision for book-c tone')).toHaveValue('');
  });

  it('keeps a RESOLVED conflict visible with both values after it left blocking_items, and lets the operator change it', async () => {
    const saved = { ...unsaved, nodes: { 'book-c': { field_conflicts: { public_note: dec('public_note', 'accept_incoming') } } }, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'u' };
    serve({ [planUrl('d1')]: planResponse('d1', { import_plan: saved }, withViews([view('public_note', { choice: 'accept_incoming' })], [])) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    const sel = await screen.findByLabelText('Decision for book-c public_note');
    expect(screen.getByLabelText('Admin-edited fields')).toHaveTextContent('admin words');
    expect(screen.getByLabelText('Admin-edited fields')).toHaveTextContent('dataset words');
    expect(sel).toHaveValue('accept_incoming');
    expect(screen.queryByText('field conflict')).not.toBeInTheDocument(); // nothing blocking any more
    fireEvent.change(sel, { target: { value: 'keep_admin' } });
    mockPost.mockResolvedValue({ data: { import_plan: saved, apply_plan: planResponse('d1').apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm plan' }));
    await waitFor(() => expect(mockPost.mock.calls[0][1].import_plan.nodes['book-c'].field_conflicts.public_note).toEqual(dec('public_note', 'keep_admin')));
  });

  it('a saved decision made for different values is not shown as chosen, and says the values changed', async () => {
    const saved = { ...unsaved, nodes: { 'book-c': { field_conflicts: { public_note: dec('public_note', 'accept_incoming', { admin_hash: 'OLD' }) } } }, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'u' };
    serve({ [planUrl('d1')]: planResponse('d1', { import_plan: saved }, withViews([view('public_note', { decision_stale: true })])) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByLabelText('Decision for book-c public_note')).toHaveValue('');
    expect(screen.getByText(/values changed since you chose/)).toBeInTheDocument();
  });
});

describe('PlanPanel: state hygiene (hydration, switching datasets, caches)', () => {
  it('switching to another dataset starts clean: no decisions, acks, confirmation or messages leak across', async () => {
    const archiveItem = { code: 'mass_archive', archive_count: 1, threshold: 20, large: false, sample: ['x'], options: [] };
    serve({
      [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [archiveItem] }),
      [planUrl('d2')]: planResponse('d2', {}, { blocking: true, blocking_items: [archiveItem] }),
    });
    function Switcher() {
      const [id, setId] = useState('d1');
      return (<><button type="button" onClick={() => setId('d2')}>switch</button><PlanPanel datasetId={id} onChanged={jest.fn()} /></>);
    }
    wrap(<Switcher />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /I confirm that 1 node/ }));
    mockPost.mockResolvedValue({ data: { import_plan: { ...unsaved, ack: { ...unsaved.ack, mass_archive: true }, saved_at: 'x', saved_by: 'u' }, apply_plan: planResponse('d1', {}, { blocking: false }).apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    expect(await screen.findByText(/Plan confirmed/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('switch'));
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith(planUrl('d2')));
    const box = await screen.findByRole('checkbox', { name: /I confirm that 1 node/ });
    expect(box).not.toBeChecked();
    expect(screen.queryByText(/Plan confirmed/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rehearse' })).toBeDisabled();
  });

  it('does not hydrate from a CACHED plan of an earlier visit: it waits for the fresh response', async () => {
    const stale = { ...unsaved, nodes: { dune: { slug_collision: 'reactivate' } }, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'old' };
    const cache = new Map<any, any>([[planUrl('d1'), { data: planResponse('d1', { import_plan: stale }, { blocking: true, blocking_items: [{ code: 'slug_collision', slug: 'dune' }] }) }]]);
    // the server now says: no saved decisions
    serve({ [planUrl('d1')]: planResponse('d1', { import_plan: unsaved }, { blocking: true, blocking_items: [{ code: 'slug_collision', slug: 'dune' }] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />, () => cache);
    const select = await screen.findByLabelText('Decision for dune');
    expect(select).toHaveValue(''); // not 'reactivate' from the stale cache
    expect(screen.getByRole('button', { name: 'Rehearse' })).toBeDisabled();
  });

  it('a failed plan load shows an error rather than loading forever', async () => {
    mockGet.mockRejectedValue({ response: { data: { message: 'Dataset not found' } } });
    wrap(<PlanPanel datasetId="gone" onChanged={jest.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the plan: Dataset not found');
  });

  it('saving keeps the cached plan (lineage, base) usable after the response omits them', async () => {
    serve({ [planUrl('d1')]: planResponse('d1', { lineage: { restores_dataset_id: 'aaaaaaaa-1', restores_revision: null }, base: { base_revision: 3, graph_revision: 3, last_publish_revision: 3, base_status: 'current' } }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByTestId('restore-lineage')).toHaveTextContent('restores dataset aaaaaaaa.');
    mockPost.mockResolvedValue({ data: { import_plan: { ...unsaved, saved_at: 'x', saved_by: 'u' }, apply_plan: planResponse('d1').apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm plan' }));
    expect(await screen.findByText('Plan confirmed.')).toBeInTheDocument();
    expect(screen.getByTestId('restore-lineage')).toBeInTheDocument();
  });

  it('refreshing the SWR cache after a save does not clobber unsaved edits in progress', async () => {
    const blocking = { code: 'slug_collision', slug: 'dune', options: ['reactivate', 'new_work_rename'] };
    serve({ [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [blocking] }) });
    function Refresher() {
      const { mutate } = useSWRConfig();
      return <button type="button" onClick={() => mutate(planUrl('d1'))}>refresh</button>;
    }
    wrap(<><Refresher /><PlanPanel datasetId="d1" onChanged={jest.fn()} /></>);
    fireEvent.change(await screen.findByLabelText('Decision for dune'), { target: { value: 'reactivate' } });
    fireEvent.click(screen.getByText('refresh'));
    await waitFor(() => expect(mockGet.mock.calls.filter((c) => c[0] === planUrl('d1')).length).toBeGreaterThan(1));
    expect(screen.getByLabelText('Decision for dune')).toHaveValue('reactivate');
  });
});

describe('Node field editor', () => {
  const row = { id: 'n1', slug: 'dune', kind: 'book', name: 'Dune', status: 'active', reader_count: 0 };
  const detail = (o: any = {}) => ({
    ...row, identifiers: [], slug_aliases: [], merged_from: [],
    url: 'https://dune.example', public_note: 'Classic', hop: 2, publisher: null, genre: 'sf', indie_status: 'indie', metadata: { tone: 'epic' },
    edit_version: 3, field_provenance: { public_note: { source: 'admin', by: 'u1', at: '2026-12-01T00:00:00Z', revision: 12 }, genre: { source: 'dataset', wave: 4 } }, ...o,
  });
  const LIST = '/recommendations/admin/nodes?status=active';
  const open = async (d: any, source: 'tables' | 'dataset' = 'tables') => {
    serve({ [LIST]: { data: [row], total: 1, page: 1, page_size: 50 }, '/recommendations/admin/nodes/n1': d, '/recommendations/admin/flags': { graph_source: source } });
    wrap(<Nodes />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await screen.findByLabelText('Node detail');
  };

  it('shows the current values and who last wrote each field', async () => {
    await open(detail());
    expect(await screen.findByLabelText('Edit node fields')).toBeInTheDocument();
    expect(screen.getByLabelText('Public note')).toHaveValue('Classic');
    expect(screen.getByLabelText('Tone')).toHaveValue('epic');
    expect(screen.getByLabelText('Hop')).toHaveValue(2);
    expect(screen.getByTestId('prov-public_note')).toHaveTextContent('edited by an admin');
    expect(screen.getByTestId('prov-public_note')).toHaveTextContent('(r12)');
    expect(screen.getByTestId('prov-genre')).toHaveTextContent('from the dataset (wave 4)');
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument(); // identity is not editable here
    expect(screen.queryByLabelText('Slug')).not.toBeInTheDocument();
  });

  it('sends only the changed fields with the loaded edit_version, then reloads and re-keys the form', async () => {
    let version = 3;
    let note = 'Classic';
    serve({
      [LIST]: { data: [row], total: 1, page: 1, page_size: 50 },
      '/recommendations/admin/nodes/n1': () => detail({ edit_version: version, public_note: note }),
      '/recommendations/admin/flags': { graph_source: 'tables' },
    });
    wrap(<Nodes />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const save = await screen.findByRole('button', { name: 'Save fields' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Public note'), { target: { value: 'Masterpiece' } });
    fireEvent.change(screen.getByLabelText('Hop'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Genre'), { target: { value: '' } });
    mockPatch.mockImplementation(async () => {
      version = 4;
      note = 'Masterpiece';
      return { data: { changed: ['public_note', 'hop', 'genre'] } };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/recommendations/admin/nodes/n1/fields', { expected_version: 3, fields: { public_note: 'Masterpiece', hop: 5, genre: null } }));
    expect(await screen.findByText('Fields saved.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Public note')).toHaveValue('Masterpiece'));
    // the re-keyed form now carries the NEW version
    fireEvent.change(screen.getByLabelText('Hop'), { target: { value: '6' } });
    mockPatch.mockResolvedValueOnce({ data: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
    await waitFor(() => expect(mockPatch).toHaveBeenLastCalledWith('/recommendations/admin/nodes/n1/fields', { expected_version: 4, fields: { hop: 6 } }));
  });

  it('a concurrent edit (409 edit_conflict) keeps what was typed and offers to load the latest values', async () => {
    let version = 3;
    let note = 'Classic';
    serve({
      [LIST]: { data: [row], total: 1, page: 1, page_size: 50 },
      '/recommendations/admin/nodes/n1': () => detail({ edit_version: version, public_note: note }),
      '/recommendations/admin/flags': { graph_source: 'tables' },
    });
    wrap(<Nodes />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    fireEvent.change(await screen.findByLabelText('Public note'), { target: { value: 'My edit' } });
    mockPatch.mockRejectedValueOnce({ response: { data: { code: 'edit_conflict', message: 'This node changed since you loaded it. Reload and re-apply your edit.' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed since you loaded it');
    expect(screen.getByLabelText('Public note')).toHaveValue('My edit'); // nothing lost
    version = 4;
    note = 'Someone else';
    fireEvent.click(screen.getByRole('button', { name: 'Load the latest values' }));
    await waitFor(() => expect(screen.getByLabelText('Public note')).toHaveValue('Someone else'));
    expect(screen.queryByRole('button', { name: 'Load the latest values' })).not.toBeInTheDocument();
  });

  it('shows a validation error from the server without remounting', async () => {
    await open(detail());
    fireEvent.change(await screen.findByLabelText('URL'), { target: { value: 'http://bad' } });
    mockPatch.mockRejectedValueOnce({ response: { data: { message: 'Invalid fields' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid fields');
    expect(screen.getByLabelText('URL')).toHaveValue('http://bad');
    expect(screen.queryByRole('button', { name: 'Load the latest values' })).not.toBeInTheDocument();
  });

  it('is hidden in legacy dataset mode (with an explanation) and for non-active nodes', async () => {
    await open(detail(), 'dataset');
    expect(await screen.findByText(/once the graph source is switched to tables/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Edit node fields')).not.toBeInTheDocument();
  });

  it('is hidden for an archived node', async () => {
    await open(detail({ status: 'archived' }));
    await screen.findByText(/reader\(s\)/);
    expect(screen.queryByLabelText('Edit node fields')).not.toBeInTheDocument();
  });

  it('does not crash on a node row from an older server (no edit_version / provenance)', async () => {
    await open(detail({ edit_version: undefined, field_provenance: undefined, metadata: undefined }));
    expect(await screen.findByLabelText('Edit node fields')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Hop'), { target: { value: '9' } });
    mockPatch.mockResolvedValueOnce({ data: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/recommendations/admin/nodes/n1/fields', { expected_version: 0, fields: { hop: 9 } }));
  });
});

describe('Review fixes', () => {
  const archiveItem = (o: any = {}) => ({ code: 'mass_archive', archive_count: 9, threshold: 5, threshold_applied: 'stale', standard_threshold: 20, stale_threshold: 5, base_status: 'unknown', large: true, sample: ['b-1'], options: ['ack.mass_archive'], ...o });
  const savedAck = (o: any = {}) => ({ ...unsaved, ack: { ...unsaved.ack, mass_archive: true, archive_count: 4, ...o }, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'u' });

  describe('archive checkbox', () => {
    it('is UNCHECKED when the saved count no longer matches the archive, and ONE click confirms the current count', async () => {
      serve({ [planUrl('d1')]: planResponse('d1', { import_plan: savedAck() }, { blocking: true, blocking_items: [archiveItem({ reason: 'count_mismatch' })] }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      const box = await screen.findByRole('checkbox', { name: /I confirm that 9 nodes/ });
      expect(box).not.toBeChecked();
      expect(screen.getByText(/does not match this archive \(9 nodes\)/)).toBeInTheDocument();
      fireEvent.click(box);
      expect(screen.getByRole('checkbox', { name: /I confirm that 9 nodes/ })).toBeChecked();
      mockPost.mockResolvedValue({ data: { import_plan: savedAck({ archive_count: 9 }), apply_plan: planResponse('d1').apply_plan } });
      fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
      await waitFor(() => expect(mockPost.mock.calls[0][1].import_plan.ack).toEqual(expect.objectContaining({ mass_archive: true, archive_count: 9 })));
    });

    it('is checked when the saved count matches', async () => {
      serve({ [planUrl('d1')]: planResponse('d1', { import_plan: savedAck({ archive_count: 9 }) }, { blocking: true, blocking_items: [archiveItem()] }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      expect(await screen.findByRole('checkbox', { name: /I confirm that 9 nodes/ })).toBeChecked();
    });
  });

  describe('stale-base banner', () => {
    it('names admin field edits as a cause', async () => {
      serve({ [planUrl('d1')]: planResponse('d1', { base: { base_revision: 3, graph_revision: 5, last_publish_revision: 3, base_status: 'stale_soft' } }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      expect(await screen.findByText(/Merges, identifier edits or admin field edits happened after r3/)).toBeInTheDocument();
    });
  });

  describe('merge acknowledgement in the review panel', () => {
    const item = { code: 'merge_requires_ack', slug: 'book-dup', survivor_uid: 's', loser_uid: 'l', loser_name: 'Book Dup', readers: 0, loser_admin_fields: [
      { field: 'public_note', loser_value: 'hand written', outcome: 'transferred' },
      { field: 'hop', loser_value: 3, survivor_value: 2, outcome: 'dropped' },
    ] };

    it('renders the backend\'s merge_requires_ack item with an acknowledgement and the admin-edited fields', async () => {
      serve({ [planUrl('d1')]: planResponse('d1', {}, { blocking: true, blocking_items: [item] }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      expect(await screen.findByText(/A merge needs your acknowledgement/)).toBeInTheDocument();
      const list = screen.getByLabelText('Admin-edited fields on the merged node');
      expect(list).toHaveTextContent('public_note: the admin edit hand written moves to the surviving node.');
      expect(list).toHaveTextContent('hop: the admin edit 3 is dropped; the survivor keeps its own 2.');
      fireEvent.click(screen.getByRole('checkbox', { name: 'I understand merging cannot be undone' }));
      mockPost.mockResolvedValue({ data: { import_plan: unsaved, apply_plan: planResponse('d1').apply_plan } });
      fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
      await waitFor(() => expect(mockPost.mock.calls[0][1].import_plan.ack.merges).toEqual(['book-dup']));
    });
  });

  describe('restore warnings', () => {
    const base = { wave: 5, generated_at: '2026-01-01', published_at: null, created_at: '2026-01-02T00:00:00Z', stats: { nodes: 4, edges: 3 }, diff_vs_published: null, graph_revision: 9 };
    it('shows the warnings the server returned, including the stale deduplicated draft', async () => {
      jest.spyOn(window, 'confirm').mockReturnValue(true);
      const archived = { ...base, id: 'aaaaaaaa-1111', label: 'old', status: 'archived', published_revision: 4 };
      mockGet.mockImplementation(async (url: string) => (url.includes('/plan') ? { data: planResponse('cccccccc-3333') } : { data: [archived] }));
      mockPost.mockResolvedValue({ data: { id: 'cccccccc-3333', deduplicated: true, warnings: ['Merges cannot be undone by a restore.', "That draft's base is stale_hard: delete it and restore again to rebase on the live graph."] } });
      wrap(<RecommendationsAdminClient />);
      fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
      const list = await screen.findByLabelText('Restore warnings');
      expect(list).toHaveTextContent('Merges cannot be undone by a restore.');
      expect(list).toHaveTextContent('base is stale_hard');
    });
  });

  describe('node field editor', () => {
    const row = { id: 'n1', slug: 'dune', kind: 'book', name: 'Dune', status: 'active', reader_count: 0 };
    const detail = (o: any = {}) => ({ ...row, identifiers: [], slug_aliases: [], merged_from: [], url: null, public_note: 'Classic', hop: 2, publisher: null, genre: null, indie_status: 'indie', metadata: {}, edit_version: 3, field_provenance: {}, ...o });
    const LIST = '/recommendations/admin/nodes?status=active';

    it('rejects an empty Hop instead of silently saving 0', async () => {
      serve({ [LIST]: { data: [row], total: 1, page: 1, page_size: 50 }, '/recommendations/admin/nodes/n1': detail(), '/recommendations/admin/flags': { graph_source: 'tables' } });
      wrap(<Nodes />);
      fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
      fireEvent.change(await screen.findByLabelText('Hop'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Hop must be a whole number');
      expect(mockPatch).not.toHaveBeenCalled();
      // a valid 0 is still allowed
      fireEvent.change(screen.getByLabelText('Hop'), { target: { value: '0' } });
      mockPatch.mockResolvedValueOnce({ data: {} });
      fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
      await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/recommendations/admin/nodes/n1/fields', { expected_version: 3, fields: { hop: 0 } }));
    });

    it('starts from FRESH data, not a cached copy of an earlier visit', async () => {
      const cache = new Map<any, any>([['/recommendations/admin/nodes/n1', { data: detail({ edit_version: 1, public_note: 'cached old note' }) }]]);
      let release: (v: any) => void = () => undefined;
      const fresh = new Promise((res) => { release = res; });
      mockGet.mockImplementation(async (url: string) => {
        if (url === LIST) return { data: { data: [row], total: 1, page: 1, page_size: 50 } };
        if (url === '/recommendations/admin/flags') return { data: { graph_source: 'tables' } };
        if (url === '/recommendations/admin/nodes/n1') return fresh;
        throw new Error(`unmocked ${url}`);
      });
      wrap(<Nodes />, () => cache);
      fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
      await screen.findByLabelText('Node detail');
      await screen.findByText('Loading the latest values…');
      expect(screen.queryByLabelText('Edit node fields')).not.toBeInTheDocument(); // the cached copy is never editable
      release({ data: detail({ edit_version: 3, public_note: 'fresh note' }) });
      expect(await screen.findByLabelText('Public note')).toHaveValue('fresh note');
      fireEvent.change(screen.getByLabelText('Hop'), { target: { value: '7' } });
      mockPatch.mockResolvedValueOnce({ data: {} });
      fireEvent.click(screen.getByRole('button', { name: 'Save fields' }));
      await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/recommendations/admin/nodes/n1/fields', { expected_version: 3, fields: { hop: 7 } }));
    });
  });

  describe('manual merge with admin-edited fields', () => {
    const row = { id: 'n1', slug: 'dune', kind: 'book', name: 'Dune', status: 'active', reader_count: 0 };
    it('shows what would be lost and merges only after a second, explicit acknowledgement', async () => {
      serve({
        '/recommendations/admin/nodes?status=active': { data: [row], total: 1, page: 1, page_size: 50 },
        '/recommendations/admin/nodes/n1': { ...row, identifiers: [], slug_aliases: [], merged_from: [], hop: 1, indie_status: 'indie', metadata: {}, edit_version: 0 },
        '/recommendations/admin/flags': { graph_source: 'dataset' },
      });
      wrap(<Nodes />);
      fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
      fireEvent.change(await screen.findByLabelText('Duplicate node id'), { target: { value: 'loser-1' } });
      fireEvent.click(screen.getByRole('checkbox', { name: /I understand this cannot be undone/ }));
      mockPost.mockRejectedValueOnce({ response: { data: { code: 'merge_admin_fields_conflict', message: 'conflict', dropped: [{ field: 'hop', loser_value: 3, survivor_value: 2 }] } } });
      fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
      const alert = await screen.findByText('Admin-edited fields would be lost');
      expect(alert.closest('[role="alert"]')).toHaveTextContent('the duplicate\'s 3 is dropped; this node keeps 2');
      expect(mockPost).toHaveBeenLastCalledWith('/recommendations/admin/nodes/n1/merge', { loser_id: 'loser-1', acknowledge: true });
      mockPost.mockResolvedValueOnce({ data: {} });
      fireEvent.click(screen.getByRole('button', { name: 'Merge anyway' }));
      await waitFor(() => expect(mockPost).toHaveBeenLastCalledWith('/recommendations/admin/nodes/n1/merge', { loser_id: 'loser-1', acknowledge: true, acknowledge_admin_fields: true }));
      expect(await screen.findByText('Merged.')).toBeInTheDocument();
      expect(screen.queryByText('Admin-edited fields would be lost')).not.toBeInTheDocument();
    });
  });
});
