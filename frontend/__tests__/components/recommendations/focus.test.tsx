import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { RecommendationsExplorer } from '@/components/recommendations/RecommendationsExplorer';
import { CALLOUT_DEFAULTS, type RecEdge, type RecNode, type RecPayload } from '@/lib/recommendations';
import { IDLE_YAW_RAD_PER_SEC, buildGalaxyLayout, makeView, maxDiskRadius, project } from '@/lib/recommendationsGalaxy';

jest.mock('@marsidev/react-turnstile', () => ({ Turnstile: () => null }));
jest.mock('next/navigation', () => ({ usePathname: () => '/recommendations', useRouter: () => ({ push: jest.fn() }) }));

let authState: { user: { id: string } | null; isLoading: boolean } = { user: null, isLoading: false };
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => authState }));

const get = jest.fn();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: (...a: unknown[]) => get(...a), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));

// PRD 9.8 worked example 1. Matches R1, R2; Next Reads b3, b7, b5, b4; the member read b1 (5) and b2 (4).
const person = (id: string, type: 'reviewer' | 'author', hop: number): RecNode => ({ id, type, name: id.toUpperCase(), indie_status: 'indie', hop });
const book = (id: string): RecNode => ({ id, type: 'book', uid: `uid-${id}`, name: `Book ${id}`, indie_status: 'indie', hop: 2 });
const nodes: RecNode[] = [person('r1', 'reviewer', 0), person('r2', 'reviewer', 1), person('a3', 'author', 1), ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'].map(book)];
let en = 0;
const rec = (from: string, to: string, edge_type: RecEdge['edge_type']): RecEdge => ({ id: `e${++en}`, from, to, relation: 'reviewed-positively', edge_type, source_url: 'https://x.test', date_found: 'd' });
const edges: RecEdge[] = [
  rec('r1', 'b1', 'full-review'), rec('r1', 'b2', 'blurb'), rec('r1', 'b3', 'explicit-recommendation'), rec('r1', 'b4', 'passing-mention'), rec('r1', 'b7', 'blurb'),
  rec('r2', 'b1', 'explicit-recommendation'), rec('r2', 'b5', 'full-review'), rec('r2', 'b7', 'explicit-recommendation'),
  rec('a3', 'b2', 'explicit-recommendation'), rec('a3', 'b6', 'explicit-recommendation'),
];
const payload: RecPayload = { schema_version: 1, generated_at: 'd', wave: 2, seeds: ['r1'], nodes, edges };

const item = (slug: string, rating: number | null, status: 'active' | 'archived' = 'active') => ({
  id: `item-${slug}`,
  node: { id: `uid-${slug}`, slug, name: `Book ${slug}`, author: null, status, archived_in_wave: null },
  rating, rating_source: 'manual' as const, read_at: null, source: 'manual', match_method: 'manual', created_at: 'd', updated_at: 'd',
});
const profile = { keep_unmatched: false, consented_at: null, last_import_at: null, last_import_source: null };
const listOf = (items: ReturnType<typeof item>[]) => ({ items, counts: { matched: items.length, archived: items.filter((i) => i.node.status === 'archived').length, unmatched: 0 }, profile, recommendations_path: '/recommendations' });
const FULL = listOf([item('b1', 5), item('b2', 4)]);

let frame: ((ts: number) => void) | null = null;
let ctxCalls: string[] = [];
beforeEach(() => {
  ctxCalls = [];
  const ctx: any = new Proxy({}, {
    get: (_t, k) => (k === 'createRadialGradient' ? () => ({ addColorStop: () => undefined }) : k === 'measureText' ? () => ({ width: 10 }) : () => { ctxCalls.push(String(k)); }),
    set: () => true,
  });
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  (global as any).Path2D = class { moveTo() {} lineTo() {} };
  (global as any).ResizeObserver = class { observe() {} disconnect() {} };
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: any) => { frame = cb; return 1; });
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  authState = { user: { id: 'u1' }, isLoading: false };
  get.mockReset();
  get.mockResolvedValue({ data: FULL });
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => jest.restoreAllMocks());

const ui = (readingList: 'off' | 'owner' | 'on' = 'on', key: string | null = 'site') => (
  <RecommendationsExplorer title="Recs" payload={payload} callouts={{ ...CALLOUT_DEFAULTS } as any} turnstileSiteKey={key} wave={2} readingList={readingList} />
);
const settle = () => act(async () => undefined);
async function mount(list: unknown = FULL, readingList: 'off' | 'owner' | 'on' = 'on') {
  get.mockResolvedValue({ data: list });
  const r = render(ui(readingList));
  await settle();
  await settle();
  act(() => { frame?.(16); });
  return r;
}

const toggle = () => screen.getByRole('button', { name: 'Focus' });
const pills = () => screen.queryByTestId('focus-pills');
const live = () => screen.getByTestId('focus-live');
const readout = () => screen.getByTestId('galaxy-readout');
const canvas = () => screen.getByTestId('galaxy-container').querySelector('canvas')!;
const esc = (target: Element = document.body, init: KeyboardEventInit = {}) => fireEvent.keyDown(target, { key: 'Escape', ...init });
const pinned = () => screen.queryByRole('button', { name: 'Unpin' }) !== null;
const radio = (name: RegExp) => screen.getByRole('radio', { name });

function screenPos(id: string) {
  const layout = buildGalaxyLayout(nodes, edges, payload.seeds);
  const p = layout.get(id)!;
  const view = makeView(900, 240, maxDiskRadius(layout.values()));
  const r = project(p.x, p.y, p.z, 0.35 + IDLE_YAW_RAD_PER_SEC / 60, 0.21, view);
  return { clientX: r.sx, clientY: r.sy };
}
function ptr(type: 'pointerdown' | 'pointerup', at: { clientX: number; clientY: number }, pointerType = 'mouse') {
  const ev = new MouseEvent(type, { bubbles: true, clientX: at.clientX, clientY: at.clientY });
  Object.defineProperty(ev, 'pointerType', { value: pointerType });
  Object.defineProperty(ev, 'pointerId', { value: 1 });
  fireEvent(canvas(), ev);
}
const tap = (at: { clientX: number; clientY: number }, kind = 'mouse') => { ptr('pointerdown', at, kind); ptr('pointerup', at, kind); };
const tapNode = (id: string) => tap(screenPos(id));
const EMPTY = { clientX: 2, clientY: 2 };
const pinViaCard = (id: string) => {
  fireEvent.click(screen.getByRole('tab', { name: /All Books/ }));
  fireEvent.click(document.getElementById(`book-${id}`)!);
};

describe('toggle: eligibility, slot and persistence', () => {
  it('is off by default, and enabled once the member has an in-graph read book', async () => {
    await mount();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(toggle()).not.toHaveAttribute('aria-disabled');
    expect(pills()).toBeNull();
    expect(localStorage.getItem('rec.focus')).toBeNull();
  });

  it('turns Focus on with aria-pressed, stores "1", shows the pills and announces the counts', async () => {
    await mount();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('rec.focus')).toBe('1');
    expect(pills()).toBeInTheDocument();
    expect(live()).toHaveTextContent('Focus on: 2 taste matches, 4 next reads');
  });

  it('applies a stored "1" on load when eligible', async () => {
    localStorage.setItem('rec.focus', '1');
    await mount();
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(pills()).toBeInTheDocument();
  });

  it('does not apply a stored "1" while ineligible, and keeps it stored', async () => {
    localStorage.setItem('rec.focus', '1');
    await mount(listOf([]));
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(toggle()).toHaveAttribute('aria-disabled', 'true');
    expect(pills()).toBeNull();
    expect(localStorage.getItem('rec.focus')).toBe('1');
  });

  it('signed out: the click opens the sign-in teaser and nothing turns on', async () => {
    authState = { user: null, isLoading: false };
    render(ui('on'));
    await settle();
    fireEvent.click(toggle());
    const dialog = screen.getByRole('dialog', { name: 'Sign in to use Focus' });
    expect(within(dialog).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toContain('/auth/login?from=');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(pills()).toBeNull();
  });

  it('signed in with an empty list: the click opens "Import to start"', async () => {
    await mount(listOf([]));
    fireEvent.click(toggle());
    const dialog = screen.getByRole('dialog', { name: 'Import to start Focus' });
    expect(dialog).toHaveTextContent('Import to start');
    expect(dialog).toHaveTextContent('Mark a few books');
    expect(pills()).toBeNull();
  });

  it('says so when the list holds only archived books', async () => {
    await mount(listOf([item('b1', 5, 'archived')]));
    fireEvent.click(toggle());
    expect(screen.getByRole('dialog', { name: 'Import to start Focus' })).toHaveTextContent('None of your saved books are in the graph right now');
  });

  it('keeps the same reserved box in every state (no layout shift), hidden until it has something to show', async () => {
    const sig = (c: HTMLElement) => { const s = c.querySelector('[data-focus-slot]')!; return `${s.tagName}.${s.className}`; };
    authState = { user: null, isLoading: true };
    const loading = render(ui('on'));
    const slot = loading.container.querySelector('[data-focus-slot]') as HTMLElement;
    expect(slot.style.visibility).toBe('hidden');
    expect(slot.getAttribute('aria-hidden')).toBe('true');
    const base = sig(loading.container);
    loading.unmount();

    authState = { user: null, isLoading: false };
    const out = render(ui('on'));
    expect(sig(out.container)).toBe(base);
    expect((out.container.querySelector('[data-focus-slot]') as HTMLElement).style.visibility).toBe('visible');
    out.unmount();

    const owner = render(ui('owner')); // signed out, owner mode: reserved and empty
    expect(sig(owner.container)).toBe(base);
    expect((owner.container.querySelector('[data-focus-slot]') as HTMLElement).style.visibility).toBe('hidden');
    owner.unmount();

    authState = { user: { id: 'u1' }, isLoading: false };
    const signed = await mount();
    expect(sig(signed.container)).toBe(base);
  });

  it('does not exist when the public flag is off', async () => {
    const off = render(ui('off'));
    await settle();
    expect(off.container.querySelector('[data-focus-slot]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Focus' })).toBeNull();
    expect(screen.queryByTestId('focus-live')).toBeNull();
  });

  it('hides the toggle and the strip while the drawer is collapsed', async () => {
    await mount();
    fireEvent.click(toggle());
    expect(pills()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide 3D Web' }));
    expect(pills()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Focus' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 3D Web' }));
    expect(pills()).toBeInTheDocument();
  });

  it('a signed-in member with one read book and no taste match can still enable Focus', async () => {
    await mount(listOf([item('b6', 5)]));
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(radio(/^Taste Matches/)).toBeDisabled();
    expect(radio(/^Next Reads/)).toBeDisabled();
    expect(radio(/^My Reads/)).toBeEnabled();
    expect(radio(/^All/)).toBeEnabled();
    expect(radio(/^All/)).toHaveAttribute('aria-checked', 'true');
  });
});

describe('pill strip', () => {
  it('is one pill-shaped track attached to the left of the Focus button, inside one right-aligned group', async () => {
    await mount();
    fireEvent.click(toggle());
    const group = screen.getByRole('radiogroup', { name: 'Focus view' });
    const box = screen.getByTestId('focus-group');
    // Focus first in the DOM, laid out right-to-left: pills attach on its left and wrap under it, still right-aligned
    expect(box.className).toContain('flex-row-reverse');
    expect(box.className).toContain('flex-wrap');
    expect(box.firstElementChild).toBe(toggle().parentElement);
    expect(box.lastElementChild).toBe(group);
    expect(box.parentElement!.className).toContain('justify-end');
    expect(box).toHaveAttribute('data-stacked', 'false');
    expect(group).toHaveAttribute('data-attached', 'true');
    expect(group.className).toContain('rounded-l-full');
    expect(group.className).toContain('rounded-r-none');
    expect(group.className).toContain('border-r-0');
    expect(toggle().className).toContain('rounded-l-none');
    expect(toggle().className).toContain('rounded-r-full');
    expect(toggle().className).toContain('self-stretch');
    expect(toggle().className).not.toContain('min-h-[44px]');
    expect(screen.getByTestId('focus-group').className).toContain('items-stretch');
    // four segments in one track, the active one highlighted, zero-count ones disabled
    const segs = within(group).getAllByRole('radio');
    expect(segs).toHaveLength(4);
    expect(segs.filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    fireEvent.click(toggle());
    expect(screen.queryByTestId('focus-pills')).toBeNull();
    expect(toggle().className).not.toContain('rounded-l-none');
    expect(toggle().className).toContain('rounded-md');
  });

  it('when the pills wrap below Focus they become a free-standing pill (still right-aligned) and Focus rounds again', async () => {
    const rect = (top: number) => ({ top, bottom: top + 28, left: 0, right: 0, width: 0, height: 28, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const spy = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.getAttribute('data-testid') === 'focus-pills' ? rect(36) : rect(0); // the pills sit lower than Focus
    });
    await mount();
    fireEvent.click(toggle());
    const group = screen.getByRole('radiogroup', { name: 'Focus view' });
    expect(screen.getByTestId('focus-group')).toHaveAttribute('data-stacked', 'true');
    expect(group).toHaveAttribute('data-attached', 'false');
    expect(group.className).toContain('rounded-full');
    expect(group.className).not.toContain('border-r-0');
    expect(toggle().className).not.toContain('rounded-l-none');
    spy.mockRestore();
    act(() => { window.dispatchEvent(new Event('resize')); }); // room again: back on one row
    expect(screen.getByTestId('focus-group')).toHaveAttribute('data-stacked', 'false');
    expect(screen.getByRole('radiogroup', { name: 'Focus view' })).toHaveAttribute('data-attached', 'true');
  });

  it('is a radiogroup with primary-role counts, short labels for small screens, and a horizontal scroller', async () => {
    await mount();
    fireEvent.click(toggle());
    const group = screen.getByRole('radiogroup', { name: 'Focus view' });
    expect(group.className).toContain('overflow-x-auto');
    expect(radio(/^All, 8/)).toBeChecked();
    expect(radio(/^Taste Matches, 2/)).toBeInTheDocument();
    expect(radio(/^Next Reads, 4/)).toBeInTheDocument();
    expect(radio(/^My Reads, 2/)).toBeInTheDocument();
    for (const short of ['Matches', 'Next', 'Mine']) expect(within(group).getAllByText(short).length).toBeGreaterThan(0);
    for (const r of within(group).getAllByRole('radio')) expect(r.className).toContain('min-h-[40px]');
  });

  it('changing the pill persists it and announces it', async () => {
    await mount();
    fireEvent.click(toggle());
    fireEvent.click(radio(/^Next Reads/));
    expect(localStorage.getItem('rec.focusPill')).toBe('next');
    expect(radio(/^Next Reads/)).toBeChecked();
    expect(live()).toHaveTextContent('Focus on: 4 next reads');
    fireEvent.click(radio(/^My Reads/));
    expect(live()).toHaveTextContent('Focus on: 2 books you have read');
  });

  it('restores the stored pill, and falls back to All when it is empty', async () => {
    localStorage.setItem('rec.focus', '1');
    localStorage.setItem('rec.focusPill', 'reads');
    const a = await mount();
    expect(radio(/^My Reads/)).toBeChecked();
    a.unmount();

    localStorage.setItem('rec.focusPill', 'matches'); // 0 matches for this member
    await mount(listOf([item('b6', 5)]));
    expect(radio(/^All/)).toBeChecked();
    expect(localStorage.getItem('rec.focusPill')).toBe('matches'); // the fallback is not persisted
  });

  it('roving tabindex and arrow keys, skipping disabled pills', async () => {
    await mount(listOf([item('b6', 5)])); // only All and My Reads are enabled
    fireEvent.click(toggle());
    expect(radio(/^All/)).toHaveAttribute('tabindex', '0');
    expect(radio(/^My Reads/)).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(radio(/^All/), { key: 'ArrowRight' });
    expect(radio(/^My Reads/)).toBeChecked();
    expect(radio(/^My Reads/)).toHaveAttribute('tabindex', '0');
    expect(radio(/^My Reads/)).toHaveFocus();
    fireEvent.keyDown(radio(/^My Reads/), { key: 'ArrowRight' });
    expect(radio(/^All/)).toBeChecked();
    fireEvent.keyDown(radio(/^All/), { key: 'End' });
    expect(radio(/^My Reads/)).toBeChecked();
    fireEvent.keyDown(radio(/^My Reads/), { key: 'Home' });
    expect(radio(/^All/)).toBeChecked();
  });

  it('a pill change clears a pin outside the new set and keeps one inside it', async () => {
    await mount();
    fireEvent.click(toggle());
    pinViaCard('b1'); // a read book
    expect(pinned()).toBe(true);
    fireEvent.click(radio(/^Taste Matches/)); // b1 is vouched for by R1/R2: still inside
    expect(pinned()).toBe(true);
    fireEvent.click(radio(/^Next Reads/)); // b1 is not in Next Reads
    expect(pinned()).toBe(false);
    expect(pills()).toBeInTheDocument(); // Focus stays on
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('legend and markers', () => {
  it('adds the three shape entries for a signed-in member only', async () => {
    await mount();
    const legend = screen.getByTestId('galaxy-legend');
    expect(within(legend).getByText(/My read/)).toBeInTheDocument();
    expect(within(legend).getByText(/Taste match/)).toBeInTheDocument();
    expect(within(legend).getByText(/Next read/)).toBeInTheDocument();
  });

  it('shows no role entries and draws no markers for a signed-out visitor', async () => {
    authState = { user: null, isLoading: false };
    render(ui('on'));
    await settle();
    expect(screen.getByTestId('galaxy-legend')).not.toHaveTextContent(/My read|Taste match|Next read/);
    expect(screen.queryByTestId('legend-read')).toBeNull();
  });

  it('draws markers in Ambient (no dimming) and Focus', async () => {
    await mount();
    ctxCalls = [];
    act(() => { frame!(32); });
    expect(ctxCalls).toContain('closePath'); // diamond / square rings
    expect(ctxCalls).toContain('arc');
  });

  it('adds nothing when the public flag is off', async () => {
    render(ui('off'));
    await settle();
    expect(screen.getByTestId('galaxy-legend')).not.toHaveTextContent(/My read/);
  });
});

describe('state machine (PRD 10.3)', () => {
  it('Ambient + toggle on (eligible) -> Focus, pin kept as is', async () => {
    await mount();
    pinViaCard('b6'); // not in any emphasized set
    expect(pinned()).toBe(true);
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(pinned()).toBe(true);
  });

  it('Ambient + toggle (ineligible) -> Ambient + prompt', async () => {
    await mount(listOf([]));
    fireEvent.click(toggle());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('Focus, no pin + tap a highlighted node -> Focus, pinned', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    expect(pinned()).toBe(true);
    expect(readout()).toHaveTextContent('Book b3');
    expect(readout()).toHaveTextContent('pinned');
    expect(pills()).toBeInTheDocument();
  });

  it('Focus widens picking for emphasized nodes only: a touch 20 px off b3 pins it in Focus, but not in Ambient', async () => {
    await mount();
    const at = screenPos('b3');
    const off = { clientX: at.clientX, clientY: at.clientY + 20 };
    tap(off, 'touch');
    expect(pinned()).toBe(false); // Ambient: the tight rule only (12 px)
    fireEvent.click(toggle());
    tap(off, 'touch');
    expect(pinned()).toBe(true);
    expect(readout()).toHaveTextContent('Book b3');
  });

  it('Focus, no pin + tap empty space -> no-op', async () => {
    await mount();
    fireEvent.click(toggle());
    tap(EMPTY);
    expect(pinned()).toBe(false);
    expect(pills()).toBeInTheDocument();
  });

  it('Focus, pinned(n) + tap n again -> no pin', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    expect(pinned()).toBe(true);
    tapNode('b3');
    expect(pinned()).toBe(false);
    expect(pills()).toBeInTheDocument();
  });

  it('Focus, pinned(n) + tap another node (even a dimmed one on a clean hit) -> pinned(m)', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    tapNode('b6'); // b6 is not emphasized (dimmed): a clean hit still selects it
    expect(readout()).toHaveTextContent('Book b6');
    expect(pinned()).toBe(true);
    expect(pills()).toBeInTheDocument();
  });

  it('Focus, pinned(n) + tap empty space -> clears the pin but stays in Focus', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    tap(EMPTY);
    expect(pinned()).toBe(false);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(pills()).toBeInTheDocument();
  });

  it('Focus + toggle off -> Ambient, the pin is kept', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(pills()).toBeNull();
    expect(localStorage.getItem('rec.focus')).toBeNull();
    expect(pinned()).toBe(true);
    expect(live()).toHaveTextContent('Focus off');
  });

  it('Focus + sign-out -> Ambient', async () => {
    const { rerender } = await mount();
    fireEvent.click(toggle());
    expect(pills()).toBeInTheDocument();
    authState = { user: null, isLoading: false };
    rerender(ui('on'));
    await settle();
    expect(pills()).toBeNull();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('galaxy-legend')).not.toHaveTextContent(/My read/);
  });

  it('Focus + the reading list becomes empty -> Ambient', async () => {
    await mount();
    fireEvent.click(toggle());
    expect(pills()).toBeInTheDocument();
    // un-read both books through their rating popovers ("Not read")
    get.mockResolvedValue({ data: listOf([]) });
    fireEvent.click(screen.getByRole('tab', { name: /All Books/ }));
    const api = (await import('@/lib/api')).default as any;
    api.delete.mockResolvedValue({});
    for (const id of ['b1', 'b2']) {
      fireEvent.click(within(document.getElementById(`book-${id}`)!).getByRole('button', { name: /Open rating/ }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not read' })); });
    }
    expect(pills()).toBeNull();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(toggle()).toHaveAttribute('aria-disabled', 'true');
  });

  it('Any + Unpin -> pin cleared, Focus unchanged', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    expect(pinned()).toBe(false);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(pills()).toBeInTheDocument();
  });

  it('keyboard parity: the For You tab lists the same people and books with Pin buttons that pin in Focus', async () => {
    await mount();
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('tab', { name: 'For You' }));
    const panel = screen.getByRole('tabpanel', { name: 'For You' });
    expect(within(panel).getAllByRole('button', { name: 'Pin' }).length).toBeGreaterThanOrEqual(6);
    fireEvent.click(within(panel).getAllByRole('button', { name: 'Pin' })[0]);
    expect(pinned()).toBe(true);
  });
});

describe('Escape ordering (D21)', () => {
  const openSuggest = () => fireEvent.click(screen.getByRole('button', { name: 'Suggest an update' }));
  const suggestDialog = () => screen.queryByRole('dialog', { name: 'Suggest an update' });

  it('Focus, pinned, no overlay: Esc clears the pin only', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    esc();
    expect(pinned()).toBe(false);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(pills()).toBeInTheDocument();
  });

  it('Focus, no pin, no overlay: Esc exits to Ambient, removes rec.focus and announces', async () => {
    await mount();
    fireEvent.click(toggle());
    esc();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(pills()).toBeNull();
    expect(localStorage.getItem('rec.focus')).toBeNull();
    expect(live()).toHaveTextContent('Focus off');
  });

  it('three presses from pinned Focus: pin, then Focus, then nothing', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    esc();
    expect(pinned()).toBe(false);
    esc();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    esc();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(pinned()).toBe(false);
  });

  it('Ambient: Esc changes nothing (a pin stays)', async () => {
    await mount();
    pinViaCard('b3');
    esc();
    expect(pinned()).toBe(true);
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('feature off: Esc changes nothing outside the suggest form', async () => {
    render(ui('off'));
    await settle();
    fireEvent.click(screen.getByRole('tab', { name: /All Books/ }));
    fireEvent.click(document.getElementById('book-b3')!);
    esc();
    expect(pinned()).toBe(true);
  });

  it('suggest form open together with a pin: the first Esc closes the form, the second clears the pin', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    openSuggest();
    expect(suggestDialog()).toBeInTheDocument();
    esc();
    expect(suggestDialog()).toBeNull();
    expect(pinned()).toBe(true);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    esc();
    expect(pinned()).toBe(false);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    esc();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('the suggest form still closes with Esc when focus is inside one of its fields', async () => {
    await mount();
    fireEvent.click(toggle());
    openSuggest();
    const field = suggestDialog()!.querySelector('input,textarea,select')!;
    esc(field);
    expect(suggestDialog()).toBeNull();
    expect(toggle()).toHaveAttribute('aria-pressed', 'true'); // one press, one thing
  });

  it('the import drawer closes first, with a pin and Focus untouched', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    fireEvent.click(screen.getByRole('tab', { name: 'For You' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import from Goodreads' }));
    expect(screen.getByRole('dialog', { name: 'Import your Goodreads list' })).toBeInTheDocument();
    esc(); // focus is not inside the dialog: the page handler closes it
    expect(screen.queryByRole('dialog', { name: 'Import your Goodreads list' })).toBeNull();
    expect(pinned()).toBe(true);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    // a second drawer, with focus inside the dialog (its file input): closes once, nothing else moves
    fireEvent.click(screen.getByRole('button', { name: 'Import from Goodreads' }));
    esc(screen.getByLabelText(/Your Goodreads export/));
    expect(screen.queryByRole('dialog', { name: 'Import your Goodreads list' })).toBeNull();
    expect(pinned()).toBe(true);
  });

  it('a rating popover closes first and leaves the pin and Focus alone', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    fireEvent.click(within(document.getElementById('book-b1')!).getByRole('button', { name: /Open rating/ }));
    expect(screen.getByRole('dialog', { name: 'Rate Book b1' })).toBeInTheDocument();
    esc();
    expect(screen.queryByRole('dialog', { name: 'Rate Book b1' })).toBeNull();
    expect(pinned()).toBe(true);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
  });

  it('the Focus prompt (and the sign-in teaser) closes first', async () => {
    authState = { user: null, isLoading: false };
    render(ui('on'));
    await settle();
    fireEvent.click(toggle());
    expect(screen.getByRole('dialog', { name: 'Sign in to use Focus' })).toBeInTheDocument();
    esc();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes only the topmost of two overlays', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    fireEvent.click(within(document.getElementById('book-b1')!).getByRole('button', { name: /Open rating/ }));
    openSuggest();
    esc();
    expect(suggestDialog()).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Rate Book b1' })).toBeInTheDocument(); // opened first, still open
    expect(pinned()).toBe(true);
    esc();
    expect(screen.queryByRole('dialog', { name: 'Rate Book b1' })).toBeNull();
    expect(pinned()).toBe(true);
    esc();
    expect(pinned()).toBe(false);
  });

  it('is ignored in an input (the catalogue search owns it)', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    const search = screen.getByRole('searchbox', { name: 'Search books' });
    fireEvent.change(search, { target: { value: 'abc' } });
    esc(search);
    expect((search as HTMLInputElement).value).toBe(''); // Catalogue's own handler cleared it
    expect(pinned()).toBe(true);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
  });

  it('is ignored during IME composition and when already handled', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    esc(document.body, { isComposing: true });
    expect(pinned()).toBe(true);
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.body.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
    document.body.dispatchEvent(handled);
    expect(handled.defaultPrevented).toBe(true);
    expect(pinned()).toBe(true);
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
  });

  it('ignores other keys', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(pinned()).toBe(true);
  });
});

describe('reduced motion and live region', () => {
  it('the existing pin announcement still works next to the Focus announcements', async () => {
    await mount();
    fireEvent.click(toggle());
    tapNode('b3');
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent(/Pinned Book b3/);
    expect(live()).toHaveTextContent('Focus on: 2 taste matches, 4 next reads');
  });

  it('every change of state changes the live text, so each one is spoken', async () => {
    await mount();
    const seen: string[] = [];
    fireEvent.click(toggle()); seen.push(live().textContent!);
    fireEvent.click(radio(/^My Reads/)); seen.push(live().textContent!);
    fireEvent.click(toggle()); seen.push(live().textContent!);
    fireEvent.click(toggle()); seen.push(live().textContent!);
    esc(); seen.push(live().textContent!);
    expect(seen).toEqual([
      'Focus on: 2 taste matches, 4 next reads',
      'Focus on: 2 books you have read',
      'Focus off',
      'Focus on: 2 books you have read',
      'Focus off',
    ]);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
  });
});
