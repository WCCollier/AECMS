import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { RecommendationsExplorer } from '@/components/recommendations/RecommendationsExplorer';
import { CALLOUT_DEFAULTS, type RecEdge, type RecNode, type RecPayload } from '@/lib/recommendations';
import { IDLE_YAW_RAD_PER_SEC, buildGalaxyLayout, makeView, maxDiskRadius, project } from '@/lib/recommendationsGalaxy';

jest.mock('@marsidev/react-turnstile', () => ({
  Turnstile: ({ onSuccess }: any) => <button type="button" onClick={() => onSuccess('tok')}>turnstile</button>,
}));

const nodes: RecNode[] = [
  { id: 'rev', type: 'reviewer', name: 'Reviewer A', indie_status: 'indie', hop: 0 },
  { id: 'auth', type: 'author', name: 'Author B', indie_status: 'indie', hop: 1 },
  { id: 'b1', type: 'book', name: 'Sword Book', author: 'Author B', genre: 'Fantasy', indie_status: 'indie', hop: 2 },
  { id: 'b2', type: 'book', name: 'Space Book', author: 'Author B', genre: 'SF', indie_status: 'small-press', hop: 2 },
];
const edges: RecEdge[] = [
  { id: 'e1', from: 'rev', to: 'b1', relation: 'reviewed-positively', edge_type: 'full-review', source_url: 'https://x.test/r', date_found: 'd' },
  { id: 'e2', from: 'auth', to: 'b1', relation: 'co-publishes', edge_type: 'authorship', source_url: 'https://x.test/a', date_found: 'd' },
];
const payload: RecPayload = { schema_version: 1, generated_at: 'd', wave: 2, seeds: ['rev'], nodes, edges };

// A canvas context that accepts every call, and a rAF we step by hand.
let frame: ((ts: number) => void) | null = null;
beforeEach(() => {
  const ctx: any = new Proxy({}, { get: (_t, k) => (k === 'createRadialGradient' ? () => ({ addColorStop: () => undefined }) : k === 'measureText' ? () => ({ width: 10 }) : () => undefined), set: () => true });
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  (global as any).Path2D = class { moveTo() {} lineTo() {} };
  (global as any).ResizeObserver = class { observe() {} disconnect() {} };
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: any) => { frame = cb; return 1; });
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const setup = (key: string | null = 'site') =>
  render(<RecommendationsExplorer title="Indie SF/F Recommendations" payload={payload} callouts={{ ...CALLOUT_DEFAULTS } as any} turnstileSiteKey={key} wave={2} />);

const container = () => screen.getByTestId('galaxy-container');
const readout = () => screen.getByTestId('galaxy-readout');
const canvas = () => container().querySelector('canvas')!;

/** Where the canvas draws a node after its first frame (900x240 is the jsdom fallback size). */
function screenPos(id: string) {
  const layout = buildGalaxyLayout(nodes, edges, payload.seeds);
  const p = layout.get(id)!;
  const view = makeView(900, 240, maxDiskRadius(layout.values()));
  const r = project(p.x, p.y, p.z, 0.35 + IDLE_YAW_RAD_PER_SEC / 60, 0.21, view);
  return { clientX: r.sx, clientY: r.sy };
}
// jsdom has no PointerEvent: build the native event from MouseEvent so clientX/Y reach React.
function ptr(type: 'pointermove' | 'pointerdown' | 'pointerup', at: { clientX: number; clientY: number }, pointerType = 'mouse') {
  const ev = new MouseEvent(type, { bubbles: true, clientX: at.clientX, clientY: at.clientY });
  Object.defineProperty(ev, 'pointerType', { value: pointerType });
  Object.defineProperty(ev, 'pointerId', { value: 1 });
  fireEvent(canvas(), ev);
}
const runFrame = () => act(() => { frame!(16); });

describe('drawer', () => {
  it('starts compact (118px), toggles to tall (380px), and hides the canvas while keeping header and chyron', () => {
    setup();
    expect(container()).toHaveStyle({ height: '118px', display: 'block' });
    fireEvent.click(screen.getByRole('button', { name: 'Tall view' }));
    expect(container()).toHaveStyle({ height: '380px' });
    fireEvent.click(screen.getByRole('button', { name: 'Compact view' }));
    expect(container()).toHaveStyle({ height: '118px' });

    fireEvent.click(screen.getByRole('button', { name: 'Hide 3D Web' }));
    expect(container()).toHaveStyle({ display: 'none' });
    expect(screen.getByRole('heading', { name: 'Indie SF/F Recommendations' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Give once' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Suggest an update' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Tall view|Compact view/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show 3D Web' }));
    expect(container()).toHaveStyle({ display: 'block' });
  });

  it('is sticky under the site header', () => {
    setup();
    const drawer = container().parentElement!;
    expect(drawer.className).toContain('sticky');
    expect(drawer.style.top).toBe('var(--header-height, 0px)');
  });

  it('puts the info pill left and the legend right, each with its × at the safe end, and collapses both to chips', () => {
    setup();
    const row = readout().parentElement!;
    expect(row).toHaveStyle({ position: 'absolute', top: '6px', left: '6px', right: '6px', display: 'flex', justifyContent: 'space-between' });
    expect(row.children[0]).toBe(readout());
    const legend = screen.getByTestId('galaxy-legend');
    expect(row.children[1]).toBe(legend);

    expect(readout().firstElementChild).toHaveTextContent('×'); // first element on the left pill
    expect(legend.lastElementChild).toHaveTextContent('×'); // last element on the right pill
    for (const w of ['Reviewers', 'Authors', 'Books']) expect(within(legend).getByText(w)).toBeInTheDocument();
    expect(within(readout()).getByText(/Drag to orbit/)).toBeInTheDocument();
    expect(within(readout()).getByText(/Drag to orbit/)).toHaveStyle({ textOverflow: 'ellipsis', whiteSpace: 'nowrap', overflow: 'hidden' });

    fireEvent.click(screen.getByRole('button', { name: 'Hide selection readout' }));
    expect(readout()).toHaveTextContent('Info');
    fireEvent.click(screen.getByRole('button', { name: 'Hide legend' }));
    expect(legend).toHaveTextContent('Legend');
    expect(within(legend).queryByText('Reviewers')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show legend' }));
    expect(within(legend).getByText('Books')).toBeInTheDocument();
  });

  it('has no seed legend entry', () => {
    setup();
    expect(screen.getByTestId('galaxy-legend')).not.toHaveTextContent(/seed/i);
  });
});

describe('selection semantics', () => {
  it('hovering a catalogue card selects it for the readout and Unpin appears only after a click', () => {
    setup();
    fireEvent.click(screen.getByRole('tab', { name: /All Books/ }));
    const card = document.getElementById('book-b1')!;
    fireEvent.mouseEnter(card);
    expect(readout()).toHaveTextContent('Sword Book — Author B · 2 connections');
    expect(readout()).not.toHaveTextContent('pinned');
    fireEvent.mouseLeave(card);
    expect(readout()).toHaveTextContent('Drag to orbit');

    fireEvent.click(card);
    expect(readout()).toHaveTextContent('pinned');
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    expect(readout()).toHaveTextContent('Drag to orbit');
    expect(screen.queryByRole('button', { name: 'Unpin' })).toBeNull();
  });

  it('mouse hover over a node in the canvas only highlights it; click pins it', () => {
    setup();
    runFrame();
    const at = screenPos('b1');

    ptr('pointermove', at);
    expect(canvas().style.cursor).toBe('pointer');
    expect(readout()).toHaveTextContent('Drag to orbit'); // no selection, no readout change
    expect(screen.queryByRole('button', { name: 'Unpin' })).toBeNull();

    ptr('pointerdown', at);
    ptr('pointerup', at);
    expect(readout()).toHaveTextContent('Sword Book — Author B · 2 connections · pinned');
    expect(screen.getByRole('button', { name: 'Unpin' })).toBeInTheDocument();

    // clicking the same node again unpins; empty space clears
    ptr('pointerdown', at);
    ptr('pointerup', at);
    expect(readout()).toHaveTextContent('Drag to orbit');
  });

  it('touch hover never highlights', () => {
    setup();
    runFrame();
    ptr('pointermove', screenPos('b1'), 'touch');
    expect(canvas().style.cursor).not.toBe('pointer');
  });

  it('a canvas click replaces a catalogue hover', () => {
    setup();
    runFrame();
    fireEvent.click(screen.getByRole('tab', { name: /All Books/ }));
    fireEvent.mouseEnter(document.getElementById('book-b2')!);
    expect(readout()).toHaveTextContent('Space Book');
    const at = screenPos('b1');
    ptr('pointerdown', at);
    ptr('pointerup', at);
    expect(readout()).toHaveTextContent('Sword Book');
  });
});

describe('suggestions', () => {
  it('opens the Turnstile form from the chyron and closes it again', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Suggest an update' }));
    const dialog = screen.getByRole('dialog', { name: 'Suggest an update' });
    expect(within(dialog).getByText('turnstile')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('hides the button when Turnstile is not configured (fail closed)', () => {
    setup(null);
    expect(screen.queryByRole('button', { name: 'Suggest an update' })).toBeNull();
  });
});
