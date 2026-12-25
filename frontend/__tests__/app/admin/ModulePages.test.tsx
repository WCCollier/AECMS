import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { AdminPagesClient } from '@/app/admin/pages/AdminPagesClient';
import { EditPageClient } from '@/app/admin/pages/[id]/edit/EditPageClient';
import { RecommendationsAdminClient } from '@/app/admin/recommendations/RecommendationsAdminClient';

const mockGet = jest.fn();
const mockPatch = jest.fn();
jest.mock('@/lib/adminApi', () => ({
  __esModule: true,
  default: { get: (...a: unknown[]) => mockGet(...a), post: jest.fn(), patch: (...a: unknown[]) => mockPatch(...a), delete: jest.fn() },
}));
jest.mock('@/lib/swr', () => ({ adminFetcher: (url: string) => mockGet(url).then((r: any) => r.data) }));
jest.mock('@/lib/backstageCaps', () => ({ useHasCap: () => () => true }));
jest.mock('@/components/admin/PageZoneEditor', () => ({ PageZoneEditor: () => <div>zone-editor</div> }));
jest.mock('@/components/admin/SectionsPageEditor', () => ({ SectionsPageEditor: () => <div>sections-editor</div> }));
jest.mock('@/components/admin/VersionHistoryPanel', () => ({ VersionHistoryPanel: () => null }));
jest.mock('@/components/admin/SiblingReorderPanel', () => ({ SiblingReorderPanel: () => null }));

const base = { content: '{}', template: 'full-width', status: 'published', visibility: 'public', published_at: null, sort_order: 0, show_in_nav: false, nav_order: 0, admin_can_edit: true, admin_can_delete: true, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const library = { ...base, id: 'lib', title: 'Library', slug: 'library', parent_id: null };
const recs = { ...base, id: 'rec', title: 'Indie Recs', slug: 'recs', parent_id: 'lib', module_key: 'recommendations' };
const plain = { ...base, id: 'pl', title: 'About', slug: 'about', parent_id: null };

const wrap = (ui: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

beforeEach(() => {
  jest.clearAllMocks();
  mockPatch.mockResolvedValue({ data: {} });
  mockGet.mockImplementation(async (url: string) => {
    if (url.startsWith('/pages?')) return { data: { data: [library, recs, plain], meta: { total: 3, total_pages: 1 } } };
    if (url === '/pages/rec') return { data: recs };
    if (url === '/pages/pl') return { data: plain };
    if (url.startsWith('/recommendations/admin/page-info')) return { data: { id: 'rec', path: '/library/recs', slug: 'recs', title: 'Indie Recs', status: 'published', visibility: 'logged_in_only' } };
    if (url.startsWith('/recommendations/admin')) return { data: [] };
    return { data: {} };
  });
});

describe('admin pages list', () => {
  it('badges module pages, hides their delete button, and links nested pages by full path', async () => {
    wrap(<AdminPagesClient />);
    const row = (await screen.findByText('Indie Recs')).closest('tr')!;
    expect(row).toHaveTextContent('Module');
    expect(row.querySelector('svg.lucide-trash-2, svg.lucide-trash2')).toBeNull();
    await waitFor(() => expect(row).toHaveTextContent('/library/recs'));
    expect(row.querySelector('a[target="_blank"]')).toHaveAttribute('href', '/library/recs');

    const plainRow = screen.getByText('About').closest('tr')!;
    expect(plainRow).not.toHaveTextContent('Module');
    expect(plainRow.querySelector('svg.lucide-trash-2, svg.lucide-trash2')).not.toBeNull();
  });
});

describe('page editor for a module page', () => {
  it('replaces the body editor with a callout and never sends content on save', async () => {
    wrap(<EditPageClient pageId="rec" />);
    expect(await screen.findByTestId('module-callout')).toHaveTextContent('rendered by the recommendations module');
    expect(screen.getByRole('link', { name: /Manage recommendations data/ })).toHaveAttribute('href', '/admin/recommendations');
    expect(screen.queryByText('sections-editor')).toBeNull();
    expect(screen.queryByText('zone-editor')).toBeNull();

    fireEvent.change(screen.getByLabelText('Visibility'), { target: { value: 'admin_only' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledWith('/pages/rec', expect.anything()));
    const body = mockPatch.mock.calls[0][1];
    expect(body).not.toHaveProperty('content');
    expect(body).not.toHaveProperty('layout');
    expect(body).toMatchObject({ slug: 'recs', parent_id: 'lib', visibility: 'admin_only', title: 'Indie Recs' });
  });

  it('still edits ordinary pages with the body editor, sending content', async () => {
    wrap(<EditPageClient pageId="pl" />);
    expect(await screen.findByText('zone-editor')).toBeInTheDocument(); // '{}' parses as a legacy page
    expect(screen.queryByTestId('module-callout')).toBeNull();
    fireEvent.change(screen.getByDisplayValue('About'), { target: { value: 'About us' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(mockPatch).toHaveBeenCalled());
    expect(mockPatch.mock.calls[0][1]).toHaveProperty('content');
  });
});

describe('recommendations admin banner', () => {
  it('shows the live path, status, visibility and a link to the page editor', async () => {
    wrap(<RecommendationsAdminClient />);
    const link = await screen.findByRole('link', { name: '/library/recs' });
    expect(link).toHaveAttribute('href', '/library/recs');
    expect(screen.getByText('signed-in members only')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Route, visibility/ })).toHaveAttribute('href', '/admin/pages/rec/edit');
  });

  it('warns when no page mounts the module', async () => {
    mockGet.mockImplementation(async (url: string) => (url.includes('page-info') ? { data: null } : { data: [] }));
    wrap(<RecommendationsAdminClient />);
    expect(await screen.findByText(/No CMS page mounts/)).toBeInTheDocument();
  });
});
