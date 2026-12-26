import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { RecommendationsExplorer } from '@/components/recommendations/RecommendationsExplorer';
import { CALLOUT_DEFAULTS, type RecEdge, type RecNode, type RecPayload } from '@/lib/recommendations';
import { IDLE_YAW_RAD_PER_SEC, buildGalaxyLayout, makeView, maxDiskRadius, project, yawToFront } from '@/lib/recommendationsGalaxy';

jest.mock('@marsidev/react-turnstile', () => ({ Turnstile: () => null }));

const node = (id: string, type: RecNode['type'], name: string, extra: Partial<RecNode> = {}): RecNode => ({ id, type, name, indie_status: 'indie', hop: type === 'book' ? 2 : 0, ...extra });
const edge = (id: string, from: string, to: string, edge_type: RecEdge['edge_type'], relation: RecEdge['relation']): RecEdge => ({
  id, from, to, relation, edge_type, source_url: `https://src.test/${id}`, date_found: 'd',
});

const nodes: RecNode[] = [
  node('rev', 'reviewer', 'Reviewer R'),
  node('auth', 'author', 'Author A', { hop: 1 }),
  node('b1', 'book', 'Book One', { author: 'Author A', genre: 'Fantasy' }),
  node('b2', 'book', 'Book Two', { author: 'Author A', genre: 'SF' }),
];
const edges: RecEdge[] = [
  edge('e1', 'rev', 'b1', 'full-review', 'reviewed-positively'),
  edge('e2', 'auth', 'b1', 'authorship', 'co-publishes'),
  edge('e3', 'rev', 'b2', 'passing-mention', 'recommends'),
  edge('e4', 'auth', 'b2', 'authorship', 'co-publishes'),
  edge('e5', 'rev', 'b2', 'full-review', 'reviewed-positively'), // duplicate neighbour: de-duplicated
];
const small: RecPayload = { schema_version: 1, generated_at: 'd', wave: 1, seeds: ['rev'], nodes, edges };

const bigNodes = [node('rev', 'reviewer', 'Reviewer R'), ...Array.from({ length: 9 }, (_, i) => node(`k${i}`, 'book', `Kbook ${i}`))];
const big: RecPayload = {
  schema_version: 1, generated_at: 'd', wave: 1, seeds: ['rev'], nodes: bigNodes,
  edges: bigNodes.slice(1).map((n, i) => edge(`g${i}`, 'rev', n.id, 'explicit-recommendation', 'recommends')),
};

let frame: ((ts: number) => void) | null = null;
let arcs: number[][] = [];
const scrolled: string[] = [];
beforeEach(() => {
  arcs = [];
  scrolled.length = 0;
  const ctx: any = new Proxy({}, {
    get: (_t, k) =>
      k === 'createRadialGradient' ? () => ({ addColorStop: () => undefined })
      : k === 'measureText' ? () => ({ width: 10 })
      : k === 'arc' ? (...a: number[]) => { arcs.push(a); }
      : () => undefined,
    set: () => true,
  });
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  (global as any).Path2D = class { moveTo() {} lineTo() {} };
  (global as any).ResizeObserver = class { observe() {} disconnect() {} };
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id); };
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: any) => { frame = cb; return 1; });
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const setup = (payload: RecPayload = small) =>
  render(<RecommendationsExplorer title="Recs" payload={payload} callouts={{ ...CALLOUT_DEFAULTS } as any} turnstileSiteKey={null} wave={1} />);

const canvas = () => screen.getByTestId('galaxy-container').querySelector('canvas')!;
const readout = () => screen.getByTestId('galaxy-readout');
const search = () => screen.getByLabelText('Search books') as HTMLInputElement;
const tab = (re: RegExp) => screen.getByRole('tab', { name: re });
const pinBtn = (name: string) => screen.getByRole('button', { name: `Pin ${name}` });
const card = (id: string) => document.getElementById(id)!;
let ts = 16;
const runFrame = () => act(() => { frame!((ts += 16)); });
const runFrames = (n: number) => { for (let i = 0; i < n; i++) runFrame(); };

function screenPos(payload: RecPayload, id: string, yaw = 0.35 + IDLE_YAW_RAD_PER_SEC / 60) {
  const layout = buildGalaxyLayout(payload.nodes, payload.edges, payload.seeds);
  const p = layout.get(id)!;
  const view = makeView(900, 240, maxDiskRadius(layout.values()));
  const r = project(p.x, p.y, p.z, yaw, 0.21, view);
  return { clientX: r.sx, clientY: r.sy };
}
function ptr(type: 'pointermove' | 'pointerdown' | 'pointerup' | 'pointercancel', at: { clientX: number; clientY: number }, pointerType = 'mouse') {
  const ev = new MouseEvent(type, { bubbles: true, clientX: at.clientX, clientY: at.clientY });
  Object.defineProperty(ev, 'pointerType', { value: pointerType });
  Object.defineProperty(ev, 'pointerId', { value: 1 });
  fireEvent(canvas(), ev);
}
const tap = (at: { clientX: number; clientY: number }, pointerType = 'mouse') => { ptr('pointerdown', at, pointerType); ptr('pointerup', at, pointerType); };

describe('expanded card', () => {
  it('expands only when pinned, never on hover, and only that card', () => {
    setup();
    fireEvent.click(tab(/All Books/));
    fireEvent.mouseEnter(card('book-b1'));
    expect(screen.queryByText(/Connections \(/)).toBeNull();
    fireEvent.mouseLeave(card('book-b1'));
    fireEvent.click(pinBtn('Book One'));
    const panel = within(card('book-b1')).getByText(/Connections \(2\)/).parentElement!;
    expect(panel).toBeInTheDocument();
    expect(within(card('book-b2')).queryByText(/Connections \(/)).toBeNull();
    fireEvent.click(pinBtn('Book One'));
    expect(screen.queryByText(/Connections \(/)).toBeNull();
  });

  it('exposes article cards with a pin button carrying aria-pressed / aria-expanded / aria-controls', () => {
    setup();
    fireEvent.click(tab(/All Books/));
    expect(card('book-b1').tagName).toBe('ARTICLE');
    expect(screen.queryAllByRole('button', { name: /^Pin / }).length).toBe(2);
    const btn = pinBtn('Book One');
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(btn.getAttribute('aria-controls')!);
    expect(panel).toBeInTheDocument();
    expect(card('book-b1')).toContainElement(panel);
    expect(screen.getByRole('status')).toHaveTextContent('Pinned Book One, 2 connections.');
  });

  it('lists both directions de-duplicated, authorship included, grouped by relation, with rows as buttons', () => {
    setup();
    fireEvent.click(tab(/All Books/));
    fireEvent.click(pinBtn('Book Two'));
    const c = card('book-b2');
    // rev has a passing mention and a full review on b2: one row, the stronger edge
    expect(within(c).getAllByRole('button', { name: 'Reviewer R' })).toHaveLength(1);
    expect(within(c).getByText(/Reviewer · reviewed positively this/)).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Author A' })).toBeInTheDocument();
    expect(within(c).getByText(/Author · wrote this/)).toBeInTheDocument();
    expect(within(c).getByText('Reviewed by')).toBeInTheDocument();
    expect(within(c).getByText('Written by')).toBeInTheDocument();
    // the reviewer's card lists the book in the other direction, including the authorship-less passing mention
    fireEvent.click(tab(/Authors & Reviewers/));
    fireEvent.click(pinBtn('Reviewer R'));
    const r = card('person-rev');
    expect(within(r).getByRole('button', { name: 'Book One' })).toBeInTheDocument();
    expect(within(r).getAllByText(/Book · reviewed positively by this/)).toHaveLength(2);
    fireEvent.click(pinBtn('Author A'));
    expect(within(card('person-auth')).getAllByRole('button', { name: /Book/ })).toHaveLength(2); // authorship both ways
    expect(within(card('person-auth')).queryByRole('link')).toBeNull(); // no source links on authorship
  });

  it('shows about 6 rows with Show N more / Show less', () => {
    setup(big);
    fireEvent.click(tab(/Authors & Reviewers/));
    fireEvent.click(pinBtn('Reviewer R'));
    const c = card('person-rev');
    expect(within(c).getAllByRole('button', { name: /Kbook/ })).toHaveLength(6);
    fireEvent.click(within(c).getByRole('button', { name: 'Show 3 more' }));
    expect(within(c).getAllByRole('button', { name: /Kbook/ })).toHaveLength(9);
    fireEvent.click(within(c).getByRole('button', { name: 'Show less' }));
    expect(within(c).getAllByRole('button', { name: /Kbook/ })).toHaveLength(6);
  });

  it('clicking a source link does not change the pin', () => {
    setup();
    fireEvent.click(tab(/Authors & Reviewers/));
    fireEvent.click(pinBtn('Reviewer R'));
    const link = within(card('person-rev')).getAllByRole('link')[0];
    fireEvent.click(link);
    expect(readout()).toHaveTextContent('Reviewer R');
    expect(readout()).toHaveTextContent('pinned');
    expect(pinBtn('Reviewer R')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('connection click', () => {
  it('pins the other node without toggling, clears a stuck hover, and moves the expansion', () => {
    setup();
    fireEvent.click(tab(/Authors & Reviewers/));
    fireEvent.click(pinBtn('Reviewer R'));
    fireEvent.mouseEnter(card('person-rev')); // a touch tap can leave hover stuck
    fireEvent.click(within(card('person-rev')).getByRole('button', { name: 'Book One' }));
    expect(readout()).toHaveTextContent('Book One — Author A · 2 connections · pinned');
    expect(screen.getByRole('button', { name: 'Unpin' })).toBeInTheDocument();
    fireEvent.click(tab(/All Books/));
    expect(within(card('book-b1')).getByText(/Connections \(2\)/)).toBeInTheDocument();
    fireEvent.click(tab(/Authors & Reviewers/));
    expect(within(card('person-rev')).queryByText(/Connections \(/)).toBeNull();
    fireEvent.click(tab(/All Books/));
    fireEvent.click(within(card('book-b1')).getByRole('button', { name: 'Reviewer R' }));
    expect(readout()).toHaveTextContent('Reviewer R');
    expect(readout()).toHaveTextContent('pinned');
  });

  it('switches tab to reach the target card, scrolls to it, and keeps filters when the target is already visible', () => {
    setup();
    fireEvent.click(tab(/Authors & Reviewers/));
    fireEvent.change(search(), { target: { value: 'Author' } }); // matches Author A (person) and both books by Author A
    fireEvent.click(pinBtn('Author A'));
    fireEvent.click(within(card('person-auth')).getByRole('button', { name: 'Book One' }));
    expect(tab(/All Books/)).toHaveAttribute('aria-selected', 'true');
    expect(search().value).toBe('Author'); // visible under the filter: not cleared
    expect(scrolled).toContain('book-b1');
  });

  it('stays put and keeps the search when the target card is already visible on the current tab', () => {
    const linked = { ...small, edges: [...edges, edge('e6', 'b1', 'b2', 'explicit-recommendation', 'recommends')] };
    setup(linked);
    fireEvent.click(tab(/All Books/));
    fireEvent.change(search(), { target: { value: 'book' } });
    fireEvent.click(pinBtn('Book One'));
    fireEvent.click(within(card('book-b1')).getByRole('button', { name: 'Book Two' }));
    expect(tab(/All Books/)).toHaveAttribute('aria-selected', 'true');
    expect(search().value).toBe('book');
    expect(scrolled).toEqual(['book-b2']);
    expect(readout()).toHaveTextContent('Book Two');
  });

  it('clears the search only when the target card is hidden everywhere', () => {
    setup();
    runFrame();
    fireEvent.click(tab(/Authors & Reviewers/));
    fireEvent.change(search(), { target: { value: 'Reviewer' } }); // hides Book Two on every tab
    tap(screenPos(small, 'b2'));
    expect(readout()).toHaveTextContent('Book Two');
    expect(tab(/All Books/)).toHaveAttribute('aria-selected', 'true');
    expect(search().value).toBe('');
    expect(scrolled).toContain('book-b2');
  });

  it('clears the genre facet too when it hides the target', () => {
    setup();
    runFrame();
    fireEvent.click(tab(/All Books/));
    fireEvent.change(screen.getByLabelText('Genre'), { target: { value: 'Fantasy' } });
    expect(document.getElementById('book-b2')).toBeNull();
    tap(screenPos(small, 'b2'));
    expect((screen.getByLabelText('Genre') as HTMLSelectElement).value).toBe('');
    expect(scrolled).toContain('book-b2');
  });

  it('preserves the genre filter when switching to another tab for a visible target', () => {
    setup();
    runFrame();
    fireEvent.click(tab(/All Books/));
    fireEvent.change(screen.getByLabelText('Genre'), { target: { value: 'Fantasy' } });
    tap(screenPos(small, 'rev')); // reviewer lives on the people tab, visible there
    expect(tab(/Authors & Reviewers/)).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(tab(/All Books/));
    expect((screen.getByLabelText('Genre') as HTMLSelectElement).value).toBe('Fantasy');
    expect(scrolled).toContain('person-rev');
  });

  it('does not scroll when a galaxy click unpins the pinned node', () => {
    setup();
    runFrame();
    fireEvent.click(tab(/All Books/));
    fireEvent.click(pinBtn('Book One'));
    runFrames(300);
    scrolled.length = 0;
    const yaw = yawToFront(buildGalaxyLayout(nodes, edges, ['rev']).get('b1')!);
    tap(screenPos(small, 'b1', yaw));
    expect(screen.queryByRole('button', { name: 'Unpin' })).toBeNull();
    expect(scrolled).toEqual([]);
  });
});

describe('galaxy hit-testing and idle rotation', () => {
  const pinned = (id: string) => {
    runFrame();
    tap(screenPos(small, id));
    runFrames(300); // converge on the front
    return yawToFront(buildGalaxyLayout(nodes, edges, ['rev']).get(id)!);
  };

  it('a touch tap near (but not on) a highlighted neighbour selects it', () => {
    setup();
    const yaw = pinned('rev');
    const nb = screenPos(small, 'b1', yaw);
    // 20 px away: outside the tight radius, inside the 28 px touch radius
    tap({ clientX: nb.clientX, clientY: nb.clientY + 20 }, 'touch');
    expect(readout()).toHaveTextContent(/Book (One|Two)/);
    expect(readout()).toHaveTextContent('pinned');
  });

  it('a tap on empty space clears the pin', () => {
    setup();
    pinned('rev');
    tap({ clientX: 2, clientY: 2 }, 'touch');
    expect(screen.queryByRole('button', { name: 'Unpin' })).toBeNull();
    expect(readout()).toHaveTextContent('Drag to orbit');
  });

  it('a touch drag past 2px but under 8px is still a tap', () => {
    setup();
    runFrame();
    const at = screenPos(small, 'b1');
    ptr('pointerdown', at, 'touch');
    ptr('pointermove', { clientX: at.clientX + 5, clientY: at.clientY }, 'touch');
    ptr('pointerup', at, 'touch');
    expect(readout()).toHaveTextContent('Book One');
  });

  it('pointercancel ends a drag without selecting anything', () => {
    setup();
    runFrame();
    const at = screenPos(small, 'b1');
    ptr('pointerdown', at, 'touch');
    ptr('pointercancel', at, 'touch');
    ptr('pointermove', at, 'touch'); // no longer dragging
    expect(readout()).toHaveTextContent('Drag to orbit');
  });

  it('keeps the galaxy still after a press and drag while pinned, but drifts again once unpinned', () => {
    setup();
    pinned('b1');
    const snap = () => { arcs = []; runFrame(); return JSON.stringify(arcs); };
    const at = screenPos(small, 'b1', yawToFront(buildGalaxyLayout(nodes, edges, ['rev']).get('b1')!));
    ptr('pointerdown', at, 'touch');
    ptr('pointermove', { clientX: at.clientX + 40, clientY: at.clientY }, 'touch');
    ptr('pointerup', { clientX: at.clientX + 40, clientY: at.clientY }, 'touch');
    expect(readout()).toHaveTextContent('pinned'); // a drag is not a click
    const a = snap();
    runFrames(30);
    expect(snap()).toBe(a);

    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    runFrame();
    const b = snap();
    runFrames(30);
    expect(snap()).not.toBe(b);
  });
});
