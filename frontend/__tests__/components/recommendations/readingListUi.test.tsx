import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RecommendationsExplorer } from '@/components/recommendations/RecommendationsExplorer';
import { CALLOUT_DEFAULTS, type RecEdge, type RecNode, type RecPayload } from '@/lib/recommendations';
import { offKey } from '@/lib/readingList/offMemory';

jest.mock('@marsidev/react-turnstile', () => ({ Turnstile: () => null }));
jest.mock('next/navigation', () => ({ usePathname: () => '/recommendations', useRouter: () => ({ push: jest.fn() }) }));

let authState: { user: { id: string } | null; isLoading: boolean } = { user: null, isLoading: false };
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => authState }));

const get = jest.fn();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: (...a: unknown[]) => get(...a), post: jest.fn(), put: jest.fn(), delete: jest.fn() } }));

const nodes: RecNode[] = [
  { id: 'rev', type: 'reviewer', name: 'Reviewer A', indie_status: 'indie', hop: 0 },
  { id: 'b1', type: 'book', uid: 'uid-b1', name: 'Sword Book', author: 'Author B', genre: 'Fantasy', indie_status: 'indie', hop: 2 },
  { id: 'b2', type: 'book', uid: 'uid-b2', name: 'Space Book', author: 'Author B', genre: 'SF', indie_status: 'indie', hop: 2 },
];
const edges: RecEdge[] = [
  { id: 'e1', from: 'rev', to: 'b1', relation: 'reviewed-positively', edge_type: 'full-review', source_url: 'https://x.test/r', date_found: 'd' },
  { id: 'e2', from: 'rev', to: 'b2', relation: 'reviewed-positively', edge_type: 'full-review', source_url: 'https://x.test/r2', date_found: 'd' },
];
const payload: RecPayload = { schema_version: 1, generated_at: 'd', wave: 2, seeds: ['rev'], nodes, edges };

beforeEach(() => {
  const ctx: any = new Proxy({}, { get: (_t, k) => (k === 'createRadialGradient' ? () => ({ addColorStop: () => undefined }) : k === 'measureText' ? () => ({ width: 10 }) : () => undefined), set: () => true });
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  (global as any).Path2D = class { moveTo() {} lineTo() {} };
  (global as any).ResizeObserver = class { observe() {} disconnect() {} };
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  authState = { user: null, isLoading: false };
  get.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => jest.restoreAllMocks());

const ui = (readingList?: 'off' | 'owner' | 'on') => (
  <RecommendationsExplorer title="Recs" payload={payload} callouts={{ ...CALLOUT_DEFAULTS } as any} turnstileSiteKey={null} wave={2} readingList={readingList} />
);
const listBody = { items: [], counts: { matched: 0, archived: 0, unmatched: 0 }, profile: { keep_unmatched: false, consented_at: null, last_import_at: null, last_import_source: null }, recommendations_path: '/recommendations' };
const notFound = () => Object.assign(new Error('nf'), { response: { status: 404 } });
const slots = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-rl-slot]'));

describe('kill switch off', () => {
  it('renders identical markup whether the flag is absent or "off", with no slot, no tab, and no network call', () => {
    const a = render(ui(undefined));
    const absent = a.container.innerHTML;
    a.unmount();
    const b = render(ui('off'));
    expect(b.container.innerHTML).toBe(absent);
    expect(slots(b.container)).toHaveLength(0);
    expect(b.container.textContent).not.toMatch(/For you/i);
    expect(get).not.toHaveBeenCalled();
  });

  it('does not call the overlay endpoint for a signed-in member', () => {
    authState = { user: { id: 'u1' }, isLoading: false };
    render(ui('off'));
    expect(get).not.toHaveBeenCalled();
  });
});

describe('reserved slot', () => {
  const signature = (c: HTMLElement) => slots(c).map((s) => `${s.tagName}.${s.className}`);

  it('keeps the same element and classes in every state', async () => {
    // signed out (teaser), still loading auth, signed in, and signed in with a 404
    const seen: string[][] = [];
    authState = { user: null, isLoading: true };
    const r1 = render(ui('on'));
    seen.push(signature(r1.container));
    r1.unmount();

    authState = { user: null, isLoading: false };
    const r2 = render(ui('on'));
    seen.push(signature(r2.container));
    r2.unmount();

    authState = { user: { id: 'u1' }, isLoading: false };
    get.mockResolvedValue({ data: listBody });
    const r3 = render(ui('on'));
    await waitFor(() => expect(get).toHaveBeenCalled());
    await act(async () => undefined);
    seen.push(signature(r3.container));
    r3.unmount();

    get.mockReset();
    get.mockRejectedValue(notFound());
    const r4 = render(ui('on'));
    await act(async () => undefined);
    seen.push(signature(r4.container));
    r4.unmount();

    expect(seen[0].length).toBeGreaterThan(0);
    for (const s of seen) expect(s).toEqual(seen[0]);
  });

  it('is hidden and inert until there is something to show, visible for the teaser', () => {
    authState = { user: null, isLoading: true };
    const loading = render(ui('on'));
    const first = slots(loading.container)[0] as HTMLElement;
    expect(first.style.visibility).toBe('hidden');
    expect(first.getAttribute('aria-hidden')).toBe('true');
    loading.unmount();

    authState = { user: null, isLoading: false };
    const out = render(ui('on'));
    const teaser = slots(out.container)[0] as HTMLElement;
    expect(teaser.style.visibility).toBe('visible');
    expect(teaser.getAttribute('aria-hidden')).toBeNull();
  });

  it('shows no teaser in owner mode for a signed-out visitor', () => {
    const { container } = render(ui('owner'));
    expect((slots(container)[0] as HTMLElement).style.visibility).toBe('hidden');
    expect(container.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
  });
});

describe('signed-out teaser', () => {
  it('opens a popover with sign-in and register links that carry the return path', () => {
    const { container } = render(ui('on'));
    fireEvent.click(container.querySelector('button[aria-haspopup="dialog"]')!);
    const dialog = screen.getByRole('dialog');
    const hrefs = Array.from(dialog.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((h) => h.startsWith('/auth/login') && h.includes('from='))).toBe(true);
    expect(hrefs.some((h) => h.startsWith('/auth/register') && h.includes('from='))).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('overlay call', () => {
  it('is made once per page view for a signed-in member', async () => {
    authState = { user: { id: 'u1' }, isLoading: false };
    get.mockResolvedValue({ data: listBody });
    const { rerender } = render(ui('on'));
    await act(async () => undefined);
    rerender(ui('on'));
    await act(async () => undefined);
    expect(get.mock.calls.filter((c) => String(c[0]).endsWith('/me/reading-list'))).toHaveLength(1);
  });

  it('remembers an owner-mode 404 and skips the next call; the memory is not written under "on"', async () => {
    authState = { user: { id: 'u1' }, isLoading: false };
    get.mockRejectedValue(notFound());
    const first = render(ui('owner'));
    await act(async () => undefined);
    expect(sessionStorage.getItem(offKey('u1'))).toContain('owner');
    first.unmount();
    get.mockClear();
    render(ui('owner'));
    await act(async () => undefined);
    expect(get).not.toHaveBeenCalled();

    sessionStorage.clear();
    get.mockRejectedValue(notFound());
    render(ui('on'));
    await act(async () => undefined);
    expect(sessionStorage.getItem(offKey('u1'))).toBeNull();
  });

  it('ignores a remembered 404 once the page renders as "on"', async () => {
    authState = { user: { id: 'u1' }, isLoading: false };
    sessionStorage.setItem(offKey('u1'), JSON.stringify({ flag: 'owner', at: Date.now() }));
    get.mockResolvedValue({ data: listBody });
    render(ui('on'));
    await act(async () => undefined);
    expect(get).toHaveBeenCalled();
    expect(sessionStorage.getItem(offKey('u1'))).toBeNull();
  });

  it('ignores an expired remembered 404', async () => {
    authState = { user: { id: 'u1' }, isLoading: false };
    sessionStorage.setItem(offKey('u1'), JSON.stringify({ flag: 'owner', at: Date.now() - 11 * 60_000 }));
    get.mockResolvedValue({ data: listBody });
    render(ui('owner'));
    await act(async () => undefined);
    expect(get).toHaveBeenCalled();
  });
});
