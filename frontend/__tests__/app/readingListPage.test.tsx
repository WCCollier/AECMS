import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReadingListClient } from '@/app/(site)/account/reading-list/ReadingListClient';

let authState: { user: { id: string } | null; isLoading: boolean } = { user: { id: 'u1' }, isLoading: false };
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => authState }));
jest.mock('@/lib/recommendations', () => ({ getRecommendationsGraph: jest.fn().mockResolvedValue({ published: false, dataset: null }) }));
jest.mock('@/components/recommendations/ImportDrawer', () => ({ ImportDrawer: () => null, PRIVACY_STATEMENT: 'privacy words' }));
const clearDevice = jest.fn();
jest.mock('@/lib/readingList/localStore', () => ({ clearReadingListDevice: () => clearDevice() }));
const api = { getReadingList: jest.fn(), putItem: jest.fn(), deleteItem: jest.fn(), purgeReadingList: jest.fn(), setKeepUnmatched: jest.fn(), setSelfNode: jest.fn(), markSelfBooksRead: jest.fn(), dismissSelfBooks: jest.fn() };
jest.mock('@/lib/readingList/api', () => ({
  getReadingList: (...a: unknown[]) => api.getReadingList(...a),
  putItem: (...a: unknown[]) => api.putItem(...a),
  deleteItem: (...a: unknown[]) => api.deleteItem(...a),
  purgeReadingList: (...a: unknown[]) => api.purgeReadingList(...a),
  setKeepUnmatched: (...a: unknown[]) => api.setKeepUnmatched(...a),
  setSelfNode: (...a: unknown[]) => api.setSelfNode(...a),
  markSelfBooksRead: (...a: unknown[]) => api.markSelfBooksRead(...a),
  dismissSelfBooks: (...a: unknown[]) => api.dismissSelfBooks(...a),
}));

const node = (id: string, name: string, status: 'active' | 'archived' = 'active') => ({ id, slug: id, name, author: 'Auth', status, archived_in_wave: status === 'archived' ? 3 : null });
const item = (id: string, name: string, status: 'active' | 'archived' = 'active', rating: number | null = 4) => ({
  id, node: node(`n-${id}`, name, status), rating, rating_source: 'manual', read_at: null, source: 'manual', match_method: null, created_at: 'd', updated_at: 'd',
});
const body = (items: any[]) => ({
  items,
  counts: { matched: items.length, archived: items.filter((i) => i.node.status === 'archived').length, unmatched: 0 },
  profile: { keep_unmatched: false, consented_at: null, last_import_at: null, last_import_source: null },
  recommendations_path: '/recommendations',
});

beforeEach(() => {
  jest.clearAllMocks();
  authState = { user: { id: 'u1' }, isLoading: false };
});

it('signed out: a sign-in link back to this page', () => {
  authState = { user: null, isLoading: false };
  render(<ReadingListClient />);
  expect(screen.getByRole('link', { name: /sign in/i }).getAttribute('href')).toBe('/auth/login?from=/account/reading-list');
  expect(api.getReadingList).not.toHaveBeenCalled();
});

it('a 404 shows the unavailable page', async () => {
  api.getReadingList.mockRejectedValue({ response: { status: 404 } });
  render(<ReadingListClient />);
  await screen.findByText(/this page isn.t available/i);
});

it('lists active books and groups removed ones separately, still editable', async () => {
  api.getReadingList.mockResolvedValue(body([item('1', 'Alpha'), item('2', 'Beta', 'archived')]));
  api.putItem.mockResolvedValue({});
  render(<ReadingListClient />);
  await screen.findByText('Alpha');
  expect(screen.getByText(/no longer in the graph/i, { selector: 'h2' })).toBeInTheDocument();
  expect(screen.getByText(/Removed in Wave 3/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('radiogroup', { name: /Rating for Beta/ })[0].querySelectorAll('button')[4]);
  await waitFor(() => expect(api.putItem).toHaveBeenCalledWith('n-2', { rating: 5 }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Beta' }));
  await waitFor(() => expect(api.deleteItem).toHaveBeenCalledWith('2'));
});

it('search filters the list', async () => {
  api.getReadingList.mockResolvedValue(body([item('1', 'Alpha'), item('2', 'Beta')]));
  render(<ReadingListClient />);
  await screen.findByText('Alpha');
  fireEvent.change(screen.getByLabelText('Search your list'), { target: { value: 'bet' } });
  expect(screen.queryByText('Alpha')).toBeNull();
  expect(screen.getByText('Beta')).toBeInTheDocument();
});

it('virtualises a long list', async () => {
  api.getReadingList.mockResolvedValue(body(Array.from({ length: 500 }, (_, i) => item(String(i), `Book ${i}`))));
  render(<ReadingListClient />);
  await screen.findByText('Book 0');
  expect(screen.getAllByRole('listitem').length).toBeLessThan(60);
});

it('delete asks for confirmation, purges and clears the device store', async () => {
  api.getReadingList.mockResolvedValue(body([item('1', 'Alpha')]));
  api.purgeReadingList.mockResolvedValue({ deleted_items: 1 });
  render(<ReadingListClient />);
  await screen.findByText('Alpha');
  fireEvent.click(screen.getByRole('button', { name: 'Delete my reading list' }));
  expect(api.purgeReadingList).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }));
  await waitFor(() => expect(api.purgeReadingList).toHaveBeenCalled());
  expect(clearDevice).toHaveBeenCalled();
});

it('shows the privacy statement and the keep-unmatched toggle', async () => {
  api.getReadingList.mockResolvedValue(body([]));
  api.setKeepUnmatched.mockResolvedValue({});
  render(<ReadingListClient />);
  await screen.findByText('privacy words');
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(api.setKeepUnmatched).toHaveBeenCalledWith(true));
});

describe('linked as you', () => {
  const me = { id: 's1', slug: 'rev', name: 'Reviewer A', kind: 'reviewer', status: 'active' };
  const books = [{ id: 'bk1', slug: 'bk1', name: 'Graphed One', author: 'X' }, { id: 'bk2', slug: 'bk2', name: 'Graphed Two', author: null }];

  it('nothing shows when not linked', async () => {
    api.getReadingList.mockResolvedValue(body([item('1', 'Alpha')]));
    render(<ReadingListClient />);
    await screen.findByText('Alpha');
    expect(screen.queryByText(/Linked as you/)).toBeNull();
  });

  it('shows the linked node with Unlink and the unmarked-books prompt; Mark all sends the ids and reloads', async () => {
    api.getReadingList.mockResolvedValue({ ...body([item('1', 'Alpha')]), self_node: me, unmarked_self_books: books });
    api.markSelfBooksRead.mockResolvedValue({});
    render(<ReadingListClient />);
    await screen.findByText(/Linked as you:/);
    expect(screen.getByText(/You have 2 graphed reviews under/)).toBeInTheDocument();
    api.getReadingList.mockResolvedValue({ ...body([item('1', 'Alpha')]), self_node: me, unmarked_self_books: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(api.markSelfBooksRead).toHaveBeenCalledWith(['bk1', 'bk2']));
    await waitFor(() => expect(screen.queryByText(/You have 2 graphed reviews/)).toBeNull());
  });

  it('Unlink calls the API with null and reloads', async () => {
    api.getReadingList.mockResolvedValue({ ...body([]), self_node: me, unmarked_self_books: [] });
    api.setSelfNode.mockResolvedValue({});
    render(<ReadingListClient />);
    api.getReadingList.mockResolvedValue({ ...body([]), self_node: null, unmarked_self_books: [] });
    fireEvent.click(await screen.findByRole('button', { name: /Unlink Reviewer A/ }));
    await waitFor(() => expect(api.setSelfNode).toHaveBeenCalledWith(null));
    await waitFor(() => expect(screen.queryByText(/Linked as you:/)).toBeNull());
  });

  it('an inactive linked node shows with Unlink and offers no prompt', async () => {
    api.getReadingList.mockResolvedValue({ ...body([]), self_node: { ...me, status: 'archived' }, unmarked_self_books: [] });
    render(<ReadingListClient />);
    await screen.findByText(/no longer in the graph/);
    expect(screen.getByRole('button', { name: /Unlink Reviewer A/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
  });
});
