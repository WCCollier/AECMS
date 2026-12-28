import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReadingListProvider } from '@/components/recommendations/ReadingListContext';
import { ReadControl } from '@/components/recommendations/ReadControl';
import type { RecNode } from '@/lib/recommendations';

// The real provider and the real ReadControl; only the HTTP layer is mocked, with answers the test releases by hand.
jest.mock('next/navigation', () => ({ usePathname: () => '/recommendations' }));
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isLoading: false }) }));
const get = jest.fn();
const put = jest.fn();
const del = jest.fn();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a), post: jest.fn() } }));

const node: RecNode = { id: 'b1', type: 'book', uid: 'uid-b1', name: 'After Moses', indie_status: 'indie', hop: 2 } as RecNode;
const profile = { keep_unmatched: true, consented_at: null, last_import_at: null, last_import_source: null };
const emptyList = { items: [], counts: { matched: 0, archived: 0, unmatched: 0 }, profile, recommendations_path: '/recommendations' };
const saved = (id: string, rating: number | null) => ({
  id, node: { id: 'uid-b1', slug: 'b1', name: 'After Moses', author: null, status: 'active', archived_in_wave: null },
  rating, rating_source: rating ? 'manual' : null, read_at: null, source: 'manual', match_method: 'manual', created_at: 'd', updated_at: 'd',
});

interface Call { url: string; body?: { rating?: number | null }; ok: (item?: unknown) => Promise<void>; fail: (status?: number) => Promise<void> }
let puts: Call[] = [];
let dels: Call[] = [];
const hold = (bucket: Call[], url: string, body: any, resolveWith: (item: unknown) => unknown) =>
  new Promise((resolve, reject) => {
    bucket.push({
      url, body,
      ok: (item) => act(async () => resolve(resolveWith(item))),
      fail: (status = 500) => act(async () => reject(Object.assign(new Error('x'), { response: { status } }))),
    });
  });

beforeEach(() => {
  puts = [];
  dels = [];
  get.mockReset();
  put.mockReset();
  del.mockReset();
  get.mockResolvedValue({ data: emptyList });
  put.mockImplementation((url: string, body: unknown) => hold(puts, url, body, (item) => ({ data: { item, resolved_node_id: 'uid-b1' } })));
  del.mockImplementation((url: string) => hold(dels, url, undefined, () => ({ data: undefined })));
  localStorage.clear();
  sessionStorage.clear();
});

const button = () => screen.getByRole('button', { name: /read After Moses|I've read After Moses/ });
const state = () => button().getAttribute('data-read-state');
const star = (n: number) => screen.getByRole('radio', { name: `${n} star${n === 1 ? '' : 's'}` });
const mount = async () => {
  render(<ReadingListProvider flag="on" nodes={[node]} edges={[]}><ReadControl node={node} /></ReadingListProvider>);
  await waitFor(() => expect(button()).toBeInTheDocument());
  await act(async () => undefined);
};
const tick = () => act(async () => undefined);
/** A click, then let the queue start whatever request it is now allowed to send. */
const click = async (el: HTMLElement, init?: object) => { fireEvent.click(el, init); await tick(); };
const firstClick = () => click(button(), { detail: 1 });
const ratingText = () => button().querySelector('svg text')?.textContent;

describe('acting while the first save is in flight', () => {
  it('a star pressed while mark is pending shows at once, is sent after mark, and is not overwritten by the mark response', async () => {
    await mount();
    await firstClick();
    expect(state()).toBe('read');
    expect(screen.getByRole('dialog', { name: /Rate After Moses/ })).toBeInTheDocument();
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({});

    await click(star(4));
    expect(state()).toBe('rated'); // immediate, optimistic
    expect(ratingText()).toBe('4');
    expect(puts).toHaveLength(1); // queued behind the mark, not racing it

    await puts[0].ok(saved('srv-1', null)); // the (older) mark response arrives
    expect(state()).toBe('rated'); // must not snap back to unrated
    expect(ratingText()).toBe('4');
    expect(puts).toHaveLength(2);
    expect(puts[1].body).toEqual({ rating: 4 });

    await puts[1].ok(saved('srv-1', 4));
    expect(state()).toBe('rated');
    expect(ratingText()).toBe('4');
    expect(star(4)).toBeChecked();
  });

  it('Not read while mark is pending deletes the saved id on the server, not the temporary one', async () => {
    await mount();
    await firstClick();
    await click(screen.getByRole('button', { name: 'Not read' }));
    expect(state()).toBe('off'); // immediate
    expect(del).not.toHaveBeenCalled(); // waits for the mark to finish
    await puts[0].ok(saved('srv-1', null));
    expect(del).toHaveBeenCalledTimes(1);
    expect(dels[0].url).toContain('/items/srv-1');
    expect(dels[0].url).not.toContain('tmp-');
    expect(state()).toBe('off'); // the mark response did not bring the book back
    await dels[0].ok();
    expect(state()).toBe('off');
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('read, Not read, read again in quick succession ends read, with calls in order', async () => {
    await mount();
    await firstClick();
    await click(screen.getByRole('button', { name: 'Not read' }));
    expect(state()).toBe('off');
    await firstClick();
    expect(state()).toBe('read');
    await puts[0].ok(saved('srv-1', null));
    await dels[0].ok();
    expect(puts).toHaveLength(2);
    await puts[1].ok(saved('srv-1', null));
    expect(state()).toBe('read');
  });
});

describe('rapid rating changes', () => {
  const alreadyRead = async () => {
    get.mockResolvedValue({ data: { ...emptyList, items: [saved('srv-1', null)], counts: { matched: 1, archived: 0, unmatched: 0 } } });
    await mount();
    fireEvent.pointerEnter(button().parentElement!, { pointerType: 'mouse' });
  };

  it('sends one write at a time, in click order, and ends on the last rating', async () => {
    await alreadyRead();
    await click(star(2));
    await click(star(3));
    await click(star(5));
    expect(ratingText()).toBe('5'); // the screen follows the latest click immediately
    expect(star(5)).toBeChecked();
    expect(puts.map((c) => c.body)).toEqual([{ rating: 2 }]);
    await puts[0].ok(saved('srv-1', 2));
    expect(ratingText()).toBe('5'); // an older answer never rewinds the display
    expect(puts.map((c) => c.body)).toEqual([{ rating: 2 }, { rating: 3 }]);
    await puts[1].ok(saved('srv-1', 3));
    expect(ratingText()).toBe('5');
    expect(puts.map((c) => c.body)).toEqual([{ rating: 2 }, { rating: 3 }, { rating: 5 }]);
    await puts[2].ok(saved('srv-1', 5));
    expect(ratingText()).toBe('5');
    expect(star(5)).toBeChecked();
  });

  it('Clear rating right after a star ends cleared', async () => {
    await alreadyRead();
    await click(star(4));
    await click(screen.getByRole('button', { name: 'Clear rating' }));
    expect(state()).toBe('read');
    await puts[0].ok(saved('srv-1', 4));
    expect(state()).toBe('read');
    await puts[1].ok(saved('srv-1', null));
    expect(puts.map((c) => c.body)).toEqual([{ rating: 4 }, { rating: null }]);
    expect(state()).toBe('read');
  });
});

describe('failures', () => {
  it('a failed first save with nothing queued rolls the book back to unread and says so', async () => {
    await mount();
    await firstClick();
    await puts[0].fail();
    expect(state()).toBe('off');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save");
  });

  it('a star queued behind a failed first save still goes through (the write is an upsert) and the book ends rated', async () => {
    await mount();
    await firstClick();
    await click(star(3));
    await puts[0].fail();
    expect(state()).toBe('rated'); // still showing what the member asked for while the next write runs
    expect(puts).toHaveLength(2);
    await puts[1].ok(saved('srv-9', 3));
    expect(state()).toBe('rated');
  });

  it('Not read after a failed first save sends no delete (the server never had the book)', async () => {
    await mount();
    await firstClick();
    await click(screen.getByRole('button', { name: 'Not read' }));
    await puts[0].fail();
    await act(async () => undefined);
    expect(del).not.toHaveBeenCalled();
    expect(state()).toBe('off');
  });

  it('a failed rating rolls back to the last rating the server confirmed', async () => {
    get.mockResolvedValue({ data: { ...emptyList, items: [saved('srv-1', 2)], counts: { matched: 1, archived: 0, unmatched: 0 } } });
    await mount();
    fireEvent.pointerEnter(button().parentElement!, { pointerType: 'mouse' });
    await click(star(5));
    expect(ratingText()).toBe('5');
    await puts[0].fail();
    expect(ratingText()).toBe('2');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save");
  });
});
