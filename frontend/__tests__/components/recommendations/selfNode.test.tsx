import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RecommendationsExplorer } from '@/components/recommendations/RecommendationsExplorer';
import { CALLOUT_DEFAULTS, type RecEdge, type RecNode, type RecPayload } from '@/lib/recommendations';

jest.mock('@marsidev/react-turnstile', () => ({ Turnstile: () => null }));
jest.mock('next/navigation', () => ({ usePathname: () => '/recommendations', useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isLoading: false }) }));

const get = jest.fn();
const put = jest.fn();
const post = jest.fn();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: (...a: unknown[]) => post(...a), delete: jest.fn() } }));

const nodes: RecNode[] = [
  { id: 'rev', uid: 'uid-rev', type: 'reviewer', name: 'Reviewer A', indie_status: 'indie', hop: 0 },
  { id: 'rev2', uid: 'uid-rev2', type: 'reviewer', name: 'Reviewer B', indie_status: 'indie', hop: 0 },
  { id: 'b1', type: 'book', uid: 'uid-b1', name: 'Sword Book', author: 'Author B', indie_status: 'indie', hop: 2 },
  { id: 'b2', type: 'book', uid: 'uid-b2', name: 'Space Book', author: 'Author B', indie_status: 'indie', hop: 2 },
];
const edges: RecEdge[] = [{ id: 'e1', from: 'rev', to: 'b1', relation: 'reviewed-positively', edge_type: 'full-review', source_url: 'https://x.test/r', date_found: 'd' }];
const payload: RecPayload = { schema_version: 1, generated_at: 'd', wave: 2, seeds: ['rev'], nodes, edges };

const self = (id: string, name: string, slug: string) => ({ id, slug, name, kind: 'reviewer', status: 'active' });
const BOOKS = [
  { id: 'uid-b1', slug: 'b1', name: 'Sword Book', author: 'Author B' },
  { id: 'uid-b2', slug: 'b2', name: 'Space Book', author: 'Author B' },
];
const listBody = (extra: object = {}) => ({
  items: [], counts: { matched: 0, archived: 0, unmatched: 0 }, profile: { keep_unmatched: false, consented_at: null, last_import_at: null, last_import_source: null },
  recommendations_path: '/recommendations', self_node: null, unmarked_self_books: [], ...extra,
});

beforeEach(() => {
  const ctx: any = new Proxy({}, { get: (_t, k) => (k === 'createRadialGradient' ? () => ({ addColorStop: () => undefined }) : k === 'measureText' ? () => ({ width: 10 }) : () => undefined), set: () => true });
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  (global as any).Path2D = class { moveTo() {} lineTo() {} };
  (global as any).ResizeObserver = class { observe() {} disconnect() {} };
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  get.mockReset();
  put.mockReset();
  post.mockReset();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => jest.restoreAllMocks());

const open = async (initial: object = {}) => {
  get.mockResolvedValue({ data: listBody(initial) });
  render(<RecommendationsExplorer title="Recs" payload={payload} callouts={{ ...CALLOUT_DEFAULTS } as any} turnstileSiteKey={null} wave={2} readingList="on" />);
  fireEvent.click(await screen.findByRole('tab', { name: /Authors & Reviewers/ }));
};
const card = (name: string) => screen.getByRole('article', { name });

it('"This is me" links the node, shows the linked state and the prompt, without a reload', async () => {
  await open();
  put.mockResolvedValue({ data: { self_node: self('uid-rev', 'Reviewer A', 'rev'), unmarked_self_books: BOOKS } });
  fireEvent.click(within(card('Reviewer A')).getByRole('button', { name: /This is me/ }));
  await waitFor(() => expect(put).toHaveBeenCalledWith('/recommendations/me/reading-list/self-node', { node_id: 'uid-rev' }));
  expect(await within(card('Reviewer A')).findByTestId('self-linked')).toHaveTextContent('Linked as you');
  const prompt = await screen.findByRole('region', { name: 'Your graphed reviews' });
  expect(prompt).toHaveTextContent('You have 2 graphed reviews under Reviewer A');
  expect(within(prompt).getByText(/Sword Book/)).toBeInTheDocument();
  expect(within(card('Reviewer A')).getByRole('button', { name: /This is me/ })).toHaveAttribute('aria-pressed', 'true');
  // one link at a time: the other reviewer no longer offers the toggle
  expect(within(card('Reviewer B')).queryByRole('button', { name: /This is me/ })).toBeNull();
});

it('"Mark all as read" sends the offered ids then refreshes the list; the prompt goes away', async () => {
  await open({ self_node: self('uid-rev', 'Reviewer A', 'rev'), unmarked_self_books: BOOKS });
  post.mockResolvedValue({ data: { created: 2, already_present: 0, rejected: 0 } });
  get.mockResolvedValue({ data: listBody({ self_node: self('uid-rev', 'Reviewer A', 'rev'), unmarked_self_books: [] }) });
  fireEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/recommendations/me/reading-list/self-node/mark-read', { node_ids: ['uid-b1', 'uid-b2'] }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Your graphed reviews' })).toBeNull());
});

it('"Not now" dismisses the offered ids and hides the prompt', async () => {
  await open({ self_node: self('uid-rev', 'Reviewer A', 'rev'), unmarked_self_books: BOOKS });
  post.mockResolvedValue({ data: { self_node: self('uid-rev', 'Reviewer A', 'rev'), unmarked_self_books: [] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/recommendations/me/reading-list/self-node/dismiss', { node_ids: ['uid-b1', 'uid-b2'] }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Your graphed reviews' })).toBeNull());
});

it('the toggle is off (aria-pressed false) on every Person card when nothing is linked, and never on book cards', async () => {
  await open();
  for (const n of ['Reviewer A', 'Reviewer B']) {
    expect(within(card(n)).getByRole('button', { name: /This is me/ })).toHaveAttribute('aria-pressed', 'false');
  }
  fireEvent.click(screen.getByRole('tab', { name: /Books/ }));
  expect(screen.queryByRole('button', { name: /This is me/ })).toBeNull();
});

it('toggling the on-state off unlinks (null) and the toggle reappears on every Person card without a reload', async () => {
  await open({ self_node: self('uid-rev', 'Reviewer A', 'rev') });
  expect(within(card('Reviewer B')).queryByRole('button', { name: /This is me/ })).toBeNull();
  put.mockResolvedValue({ data: { self_node: null, unmarked_self_books: [] } });
  fireEvent.click(within(card('Reviewer A')).getByRole('button', { name: /This is me/, pressed: true }));
  await waitFor(() => expect(put).toHaveBeenCalledWith('/recommendations/me/reading-list/self-node', { node_id: null }));
  expect(await within(card('Reviewer A')).findByRole('button', { name: /This is me/, pressed: false })).toBeInTheDocument();
  expect(within(card('Reviewer B')).getByRole('button', { name: /This is me/, pressed: false })).toBeInTheDocument();
});

it('a link to a node absent from the payload hides the toggle on all rendered cards', async () => {
  await open({ self_node: { ...self('uid-gone', 'Gone Person', 'gone'), status: 'archived' } });
  expect(screen.queryByRole('button', { name: /This is me/ })).toBeNull();
});

it('a linked node that left the graph shows gracefully, still untoggleable, and no prompt', async () => {
  await open({ self_node: { ...self('uid-rev', 'Reviewer A', 'rev'), status: 'archived' } });
  expect(within(card('Reviewer A')).getByTestId('self-linked')).toHaveTextContent('no longer in the graph');
  expect(within(card('Reviewer A')).getByRole('button', { name: /This is me/, pressed: true })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Your graphed reviews' })).toBeNull();
});
