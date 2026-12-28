import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import adminApi from '@/lib/adminApi';
import { GraphHealth, Nodes, PlanPanel, TableApplyBanner } from '@/app/admin/recommendations/GraphTools';

jest.mock('@/lib/adminApi', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  getErrorMessage: (e: any) => e?.response?.data?.message || e?.message || 'An error occurred',
}));

const api = adminApi as jest.Mocked<typeof adminApi>;
const wrap = (ui: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

const summary = (o: Record<string, number> = {}) => ({
  created: 0, updated: 0, renamed: 0, reactivated: 0, archived: 0, merged: 0,
  edges_added: 0, edges_updated: 0, edges_retired: 0, identifiers_added: 0, shortlist_changed: 0, ...o,
});
// Exactly what GraphAdminService.plan()/resolve() return.
const unsaved = { version: 1, nodes: {}, ack: { merges: [], mass_archive: false, reclaim_merged_alias: [], stale_base: false }, saved_at: null, saved_by: null };
const planResponse = (over: Record<string, unknown> = {}, apply: Record<string, unknown> = {}) => ({
  dataset_id: 'd1',
  import_plan: unsaved,
  apply_plan: { blocking: false, blocking_items: [], warnings: [], summary: summary({ created: 3, edges_added: 5 }), ...apply },
  ...over,
});
const get = (map: Record<string, unknown>) =>
  api.get.mockImplementation((url: string) => (url in map ? Promise.resolve({ data: map[url] }) : Promise.reject(new Error(`unmocked ${url}`))));

beforeEach(() => jest.resetAllMocks());

describe('PlanPanel', () => {
  const PLAN = '/recommendations/admin/datasets/d1/plan';

  it('renders the wrapped plan response without crashing', async () => {
    get({ [PLAN]: planResponse({}, { warnings: [{ code: 'w', message: 'Heads up' }] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByText(/3 new nodes · 5 edges added/)).toBeInTheDocument();
    expect(screen.getByText('Heads up')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm plan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rehearse' })).toBeDisabled();
  });

  it('shows a blocking item and saves decisions, then confirms and rehearses', async () => {
    const blocking = { code: 'slug_collision', slug: 'dune', options: ['reactivate', 'new_work_reclaim_slug', 'new_work_rename'] };
    get({ [PLAN]: planResponse({}, { blocking: true, blocking_items: [blocking] }) });
    const onChanged = jest.fn();
    wrap(<PlanPanel datasetId="d1" onChanged={onChanged} />);
    await screen.findByText('Apply plan:', { exact: false });
    fireEvent.change(screen.getByLabelText('Decision for dune'), { target: { value: 'reactivate' } });
    const saved = { version: 1, nodes: { dune: { slug_collision: 'reactivate' } }, ack: unsaved.ack, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'u1' };
    api.post.mockResolvedValueOnce({ data: { import_plan: saved, apply_plan: { blocking: false, blocking_items: [], warnings: [], summary: summary({ created: 1 }) } } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    expect(await screen.findByText('Plan confirmed.')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/resolve', { import_plan: expect.objectContaining({ nodes: { dune: { slug_collision: 'reactivate' } } }) });
    expect(api.post.mock.calls[0][1]).not.toHaveProperty('import_plan.saved_at');
    // cache now holds the resolved plan in the real shape: panel still renders
    expect(await screen.findByText(/1 new nodes/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm plan' })).toBeInTheDocument();

    api.post.mockResolvedValueOnce({
      data: {
        rehearsal: { dataset_id: 'd1', wave: 8, counts: { created: 1, updated: 0, archived: 0, merged: 0, edges_added: 2, edges_retired: 0, edges_updated: 0, identifiers_added: 0, shortlist_changed: 0 }, roundtrip_equal: true, rehearsed_at: '2026-12-01T00:00:00.000Z' },
        import_report: { kind: 'rehearsal' },
      },
    });
    const rehearse = screen.getByRole('button', { name: 'Rehearse' });
    expect(rehearse).toBeEnabled();
    fireEvent.click(rehearse);
    expect(await screen.findByText(/round-trip matches/)).toHaveTextContent('Rehearsal: 1 new nodes · 2 edges added · public payload round-trip matches');
    expect(api.post).toHaveBeenLastCalledWith('/recommendations/admin/datasets/d1/rehearse');
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  describe('explicit archive confirmation', () => {
    const archiveItem = (over: Record<string, unknown> = {}) => ({ code: 'mass_archive', archive_count: 1, threshold: 20, large: false, sample: ['book-d'], options: ['ack.mass_archive'], ...over });

    it('asks for an explicit, counted confirmation even for ONE archived node, and posts ack.mass_archive', async () => {
      get({ [PLAN]: planResponse({}, { blocking: true, blocking_items: [archiveItem()], summary: summary({ archived: 1 }) }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      expect(await screen.findByText('book-d')).toBeInTheDocument();
      expect(screen.queryByText(/Large share of the graph/)).not.toBeInTheDocument();
      const box = screen.getByRole('checkbox', { name: 'I confirm that 1 node will be archived' });
      expect(box).not.toBeChecked();
      fireEvent.click(box);
      api.post.mockResolvedValueOnce({ data: { import_plan: { ...unsaved, ack: { ...unsaved.ack, mass_archive: true }, saved_at: 'x', saved_by: 'u' }, apply_plan: { blocking: false, blocking_items: [], warnings: [], summary: summary({ archived: 1 }) } } });
      fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
      expect(await screen.findByText('Plan confirmed.')).toBeInTheDocument();
      expect(api.post).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/resolve', { import_plan: expect.objectContaining({ ack: expect.objectContaining({ mass_archive: true }) }) });
    });

    it('shows a stronger warning, the count and the sample when it is a large share', async () => {
      get({ [PLAN]: planResponse({}, { blocking: true, blocking_items: [archiveItem({ archive_count: 29, large: true, sample: ['b-1', 'b-2'] })] }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      expect(await screen.findByRole('alert')).toHaveTextContent('Large share of the graph: 29 nodes would be archived (the usual limit is 20)');
      expect(screen.getByText(/b-1, b-2, … and 27 more/)).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'I confirm that 29 nodes will be archived (a large share of the graph)' })).toBeInTheDocument();
    });
  });

  describe('stale base', () => {
    const base = (status: string) => ({ base_revision: 3, graph_revision: 5, last_publish_revision: status === 'stale_hard' ? 4 : 3, base_status: status });

    it('hard stale: a blocking explanation and NO acknowledgement checkbox', async () => {
      get({ [PLAN]: planResponse({ base: base('stale_hard') }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      expect(await screen.findByText('Stale base: this draft cannot be published')).toBeInTheDocument();
      expect(screen.getByText(/no acknowledgement overrides this/)).toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    it('soft stale: an explicit acknowledgement that is saved as ack.stale_base', async () => {
      get({ [PLAN]: planResponse({ base: base('stale_soft') }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      const box = await screen.findByRole('checkbox', { name: /reviewed the changes since r3/ });
      expect(screen.getByText(/live is now r5/)).toBeInTheDocument();
      fireEvent.click(box);
      api.post.mockResolvedValueOnce({ data: { import_plan: { ...unsaved, saved_at: 'x', saved_by: 'u' }, apply_plan: { blocking: false, blocking_items: [], warnings: [], summary: summary() } } });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm plan' }));
      await waitFor(() => expect(api.post).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/resolve', { import_plan: expect.objectContaining({ ack: expect.objectContaining({ stale_base: true }) }) }));
    });

    it('current base and legacy base show no checkbox; legacy says it cannot be checked', async () => {
      get({ [PLAN]: planResponse({ base: { ...base('current'), base_revision: 5 } }) });
      const { unmount } = wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      await screen.findByText('Apply plan:', { exact: false });
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      unmount();
      get({ [PLAN]: planResponse({ base: { ...base('unknown'), base_revision: null } }) });
      wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
      expect(await screen.findByText(/without a base revision/)).toBeInTheDocument();
    });
  });

  it('Confirm plan with no blocking items posts the empty plan and enables Rehearse', async () => {
    get({ [PLAN]: planResponse() });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    api.post.mockResolvedValueOnce({ data: { import_plan: { ...unsaved, saved_at: 'x', saved_by: 'u' }, apply_plan: planResponse().apply_plan } });
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm plan' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rehearse' })).toBeEnabled());
  });

  it('hydrates previously saved decisions and the confirmed flag', async () => {
    const saved = { version: 1, nodes: { dune: { action: 'new', slug_collision: 'new_work_rename', rename_to: 'dune-2' } }, ack: { merges: [], mass_archive: true, reclaim_merged_alias: [] }, saved_at: '2026-12-01T00:00:00.000Z', saved_by: 'u1' };
    get({ [PLAN]: planResponse({ import_plan: saved }, { blocking: true, blocking_items: [{ code: 'slug_collision', slug: 'dune' }, { code: 'mass_archive' }] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByLabelText('Decision for dune')).toHaveValue('new_work_rename');
    expect(screen.getByLabelText('New slug for dune')).toHaveValue('dune-2');
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Rehearse' })).toBeEnabled();
  });

  it('shows carried (unconfirmed) decisions, keeps acks unchecked, keeps Rehearse disabled and posts them on confirm', async () => {
    const carriedPlan = { version: 1, nodes: { dune: { slug_collision: 'new_work_rename', rename_to: 'dune-2' } }, ack: { merges: [], mass_archive: true, reclaim_merged_alias: [], stale_base: true }, saved_at: null, saved_by: null };
    get({ [PLAN]: planResponse({ import_plan: carriedPlan, base: { base_revision: 3, graph_revision: 5, last_publish_revision: 3, base_status: 'stale_soft' } }, { blocking: true, blocking_items: [{ code: 'slug_collision', slug: 'dune' }, { code: 'mass_archive', archive_count: 1, threshold: 20, large: false, sample: ['x'], options: [] }] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByLabelText('Decision for dune')).toHaveValue('new_work_rename');
    expect(screen.getByLabelText('New slug for dune')).toHaveValue('dune-2');
    expect(screen.getByText(/carried over from the superseded draft/)).toBeInTheDocument();
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Rehearse' })).toBeDisabled();
    api.post.mockResolvedValueOnce({ data: { import_plan: { ...carriedPlan, saved_at: 'x', saved_by: 'u' }, apply_plan: planResponse().apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decisions' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/resolve', { import_plan: expect.objectContaining({ nodes: { dune: { slug_collision: 'new_work_rename', rename_to: 'dune-2' } }, ack: expect.objectContaining({ mass_archive: false, stale_base: false }) }) }));
  });

  it('the soft-stale acknowledgement stays visible after saving, even if the response has no base', async () => {
    get({ [PLAN]: planResponse({ base: { base_revision: 3, graph_revision: 5, last_publish_revision: 3, base_status: 'stale_soft' } }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /reviewed the changes since r3/ }));
    api.post.mockResolvedValueOnce({ data: { import_plan: { ...unsaved, ack: { ...unsaved.ack, stale_base: true }, saved_at: 'x', saved_by: 'u' }, apply_plan: planResponse().apply_plan } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm plan' }));
    expect(await screen.findByText('Plan confirmed.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /reviewed the changes since r3/ })).toBeChecked();
    expect(screen.getByText(/live is now r5/)).toBeInTheDocument();
  });

  it('does not hydrate (Rehearse disabled) when saved_at is null', async () => {
    get({ [PLAN]: planResponse({}, { blocking: true, blocking_items: [{ code: 'slug_collision', slug: 'dune' }] }) });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByLabelText('Decision for dune')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Rehearse' })).toBeDisabled();
  });

  it('tolerates missing arrays and surfaces a malformed response instead of crashing', async () => {
    get({ [PLAN]: { dataset_id: 'd1', import_plan: unsaved, apply_plan: { blocking: false, summary: summary() } } });
    const { unmount } = wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByText('no changes')).toBeInTheDocument();
    unmount();
    get({ [PLAN]: { blocking: false, summary: summary() } });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/not in the expected shape/);
  });

  it('shows the server error when resolve fails', async () => {
    get({ [PLAN]: planResponse() });
    wrap(<PlanPanel datasetId="d1" onChanged={jest.fn()} />);
    api.post.mockRejectedValueOnce({ response: { data: { message: 'Invalid import_plan' } } });
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm plan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid import_plan');
  });
});

describe('TableApplyBanner', () => {
  it('renders nothing when ok', () => {
    const { container } = render(<TableApplyBanner status="ok" defaulted={[]} datasetId="d1" onRetried={jest.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('retries and reports a failed reapply that returned 200', async () => {
    const onRetried = jest.fn();
    render(<TableApplyBanner status="failed" defaulted={[{ code: 'slug_collision', slug: 'dune', applied: 'new' }]} datasetId="d1" onRetried={onRetried} />);
    expect(screen.getByText(/slug_collision · dune → new/)).toBeInTheDocument();
    api.post.mockResolvedValueOnce({ data: { table_apply: 'failed', import_report: { error: 'boom' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Retry failed: boom/)).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/recommendations/admin/datasets/d1/reapply');
    expect(onRetried).toHaveBeenCalled();
  });
});

describe('Nodes and node detail', () => {
  const row = { id: 'n1', slug: 'dune', kind: 'book', name: 'Dune', author_name: 'Frank Herbert', status: 'active', merged_into_id: null, first_wave: 1, last_wave: 8, archived_in_wave: null, reader_count: 4 };
  const detail = {
    ...row,
    identifiers: [{ id: 'i1', node_id: 'n1', kind: 'isbn13', value_norm: '9780441013593', value_raw: '978-0-441-01359-3', source: 'manual' }],
    slug_aliases: [{ slug: 'dune-old' }],
    merged_from: [],
  };

  it('lists nodes from {data,total,page,page_size} and opens the detail', async () => {
    get({ '/recommendations/admin/nodes?status=active': { data: [row], total: 1, page: 1, page_size: 50 }, '/recommendations/admin/nodes/n1': detail });
    wrap(<Nodes />);
    expect(await screen.findByText('Dune')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByLabelText('Node detail')).toBeInTheDocument();
    expect(screen.getByText('isbn13: 978-0-441-01359-3')).toBeInTheDocument();
    expect(screen.getByText('dune-old')).toBeInTheDocument();
    expect(screen.getByText(/4 reader\(s\)/)).toBeInTheDocument();

    api.delete.mockResolvedValueOnce({ data: undefined });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/recommendations/admin/nodes/n1/identifiers/i1'));

    api.put.mockResolvedValueOnce({ data: {} });
    fireEvent.change(screen.getByLabelText('Identifier value'), { target: { value: '9780441013593' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/recommendations/admin/nodes/n1/identifiers', { kind: 'isbn13', value: '9780441013593' }));

    api.post.mockResolvedValueOnce({ data: { loser_id: 'n2' } });
    fireEvent.change(screen.getByLabelText('Duplicate node id'), { target: { value: 'n2' } });
    fireEvent.click(screen.getByLabelText(/cannot be undone$/));
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/recommendations/admin/nodes/n1/merge', { loser_id: 'n2', acknowledge: true }));
  });

  it('shows the empty state', async () => {
    get({ '/recommendations/admin/nodes?status=active': { data: [], total: 0, page: 1, page_size: 50 } });
    wrap(<Nodes />);
    expect(await screen.findByText('No nodes.')).toBeInTheDocument();
  });
});

describe('GraphHealth', () => {
  const verifyOk = {
    ok: true,
    counts: { nodes_active: 40, nodes_archived: 1, nodes_merged: 0, edges_active: 90, seeds: 3, shortlist_items: 2 },
    blocking_items: 0, defaulted_decisions: 0, second_apply_changes: 0,
    rehearsal: { recorded: true, kind: 'rehearsal', dataset_id: 'd1', wave: 8, at: '2026-12-01T00:00:00.000Z' },
  };

  it('verifies, backfills (import_report shape) and flips the source', async () => {
    get({ '/recommendations/admin/flags': { graph_source: 'dataset' }, '/recommendations/admin/graph/verify': verifyOk });
    wrap(<GraphHealth />);
    expect(await screen.findByText('dataset')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('Verify: all checks pass')).toBeInTheDocument();
    expect(screen.getByText('40 active nodes · 90 active edges · 3 seeds')).toBeInTheDocument();
    expect(screen.getByText(/Rehearsal: recorded \(rehearsal\)/)).toBeInTheDocument();

    api.post.mockResolvedValueOnce({
      data: { dry_run: false, dataset_id: 'd0', wave: 7, import_report: { kind: 'backfill', counts: { created: 40, updated: 0, archived: 0, merged: 0, edges_added: 90, edges_retired: 0, edges_updated: 0, identifiers_added: 0, shortlist_changed: 0 }, defaulted_decisions: [] } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Backfill from published' }));
    expect(await screen.findByText(/Backfill finished: 40 new nodes · 90 edges added\./)).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/recommendations/admin/graph/backfill?apply=true');

    api.put.mockResolvedValueOnce({ data: { graph_source: 'tables' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to tables' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/recommendations/admin/flags', { graph_source: 'tables' }));
  });

  it('after the cutover, explains that the payload comparison is informational and shows the revision', async () => {
    get({
      '/recommendations/admin/flags': { graph_source: 'tables' },
      '/recommendations/admin/graph/verify': { ...verifyOk, mode: 'tables_integrity', graph_revision: 9, changes_since_publish: 2, read_model_matches_tables: true, payload_comparison_informational: true },
    });
    wrap(<GraphHealth />);
    await screen.findByText('tables');
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText(/Live graph r9 · 2 changes \(merges, identifier edits\) since the last publish/)).toHaveTextContent('Public read model matches the tables');
  });

  it('shows the not-ready verify result and a cutover gate error', async () => {
    get({ '/recommendations/admin/flags': { graph_source: 'dataset' }, '/recommendations/admin/graph/verify': { ...verifyOk, ok: false, error: 'no_published_dataset', rehearsal: { recorded: false, kind: null, dataset_id: null, wave: null, at: null } } });
    wrap(<GraphHealth />);
    await screen.findByText('dataset');
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('Verify: not ready (no_published_dataset)')).toBeInTheDocument();
    api.put.mockRejectedValueOnce({ response: { data: { message: 'The cutover gate is not satisfied: rehearsal' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to tables' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('cutover gate');
  });
});
