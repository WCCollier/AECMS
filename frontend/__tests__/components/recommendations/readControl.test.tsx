import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { ReadControl, HOVER_LEAVE_MS } from '@/components/recommendations/ReadControl';
import { SLOT_CLASS } from '@/components/recommendations/ReservedSlot';
import { closeTopOverlay } from '@/lib/overlayStack';
import type { RecNode } from '@/lib/recommendations';

let rlImpl: any = null;
jest.mock('@/components/recommendations/ReadingListContext', () => ({ useReadingList: () => rlImpl }));

const node: RecNode = { id: 'b1', type: 'book', uid: 'uid-b1', name: 'After Moses', indie_status: 'indie', hop: 2 } as RecNode;
type Item = { id: string; rating: number | null; node: { id: string; status: string } };

let gate: { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } | null = null;
const deferred = () => {
  let resolve!: () => void, reject!: (e: unknown) => void;
  const promise = new Promise<void>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};

/** A tiny stand-in for the reading-list context with the same optimistic-then-await shape as the real one. */
function Harness({ initial = [] as Item[], slot = 'control', failMark = false }: { initial?: Item[]; slot?: string; failMark?: boolean }) {
  const [items, setItems] = useState<Item[]>(initial);
  rlImpl = {
    slot,
    signInHref: '/login',
    registerHref: '/register',
    byUid: new Map(items.map((i) => [i.node.id, i])),
    mark: async () => {
      const before = items;
      setItems([{ id: 'tmp', rating: null, node: { id: 'uid-b1', status: 'active' } }, ...items]);
      try {
        await gate?.promise;
        if (failMark) throw new Error('x');
      } catch (e) {
        setItems(before);
        throw e;
      }
    },
    setRating: async (_n: RecNode, rating: number | null) => setItems((l) => l.map((i) => ({ ...i, rating }))),
    remove: async () => setItems([]),
  };
  return <ReadControl node={node} />;
}

const read = (rating: number | null = null): Item[] => [{ id: 'i1', rating, node: { id: 'uid-b1', status: 'active' } }];
const button = () => screen.getByRole('button', { name: /read After Moses|I've read After Moses/ });
const dialog = () => screen.queryByRole('dialog', { name: /Rate After Moses/ });
const state = () => button().getAttribute('data-read-state');
const hoverOn = () => fireEvent.pointerEnter(button().parentElement!, { pointerType: 'mouse' });
const hoverOff = () => fireEvent.pointerLeave(button().parentElement!, { pointerType: 'mouse' });
const flush = () => act(async () => undefined);

// jsdom has no PointerEvent: a minimal one that carries pointerType
class FakePointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: any = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? '';
  }
}
(window as any).PointerEvent = FakePointerEvent;

beforeEach(() => {
  jest.useFakeTimers();
  gate = null;
});
afterEach(() => jest.useRealTimers());

describe('button look', () => {
  it('has the Pin button box and a fixed matching slot', () => {
    render(<Harness />);
    expect(button().className).toContain('h-5');
    expect(button().className).toContain('px-1.5');
    expect(button().className).toContain('text-[11px]');
    expect(SLOT_CLASS).toContain('h-5');
  });

  it('shows book + check when unread (off colours)', () => {
    render(<Harness />);
    expect(state()).toBe('off');
    expect(button()).toHaveAttribute('aria-pressed', 'false');
    expect(button().className).toContain('border-border');
    expect(button().querySelector('[data-read-icon="check"] svg')).not.toBeNull();
  });

  it('shows book + check in the on colours when read and unrated', () => {
    render(<Harness initial={read()} />);
    expect(state()).toBe('read');
    expect(button().className).toContain('bg-accent');
    expect(button().querySelector('[data-read-icon="check"]')).not.toBeNull();
  });

  it('replaces the check with the rating when rated; never both', () => {
    render(<Harness initial={read(4)} />);
    expect(state()).toBe('rated');
    const icon = button().querySelector('[data-read-icon="rated"]')!;
    expect(icon).toHaveTextContent('4★');
    expect(icon.querySelectorAll('svg')).toHaveLength(1); // the book only, no check
    expect(button()).toHaveAttribute('aria-label', expect.stringContaining('rated 4 of 5'));
  });
});

describe('off -> on', () => {
  it('opens the rating pop-out on the first click, while mark() is still in flight', async () => {
    gate = deferred();
    render(<Harness />);
    expect(dialog()).toBeNull();
    fireEvent.click(button(), { detail: 1 });
    // the server has not answered yet
    expect(state()).toBe('read');
    expect(dialog()).not.toBeNull();
    expect(within(dialog()!).getAllByRole('radio')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Clear rating' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Not read' })).toBeInTheDocument();
    expect(button()).not.toBeDisabled();
    await act(async () => gate!.resolve());
    expect(dialog()).not.toBeNull();
  });

  it('rolls back and reports the error when marking fails', async () => {
    gate = deferred();
    render(<Harness failMark />);
    fireEvent.click(button(), { detail: 1 });
    expect(dialog()).not.toBeNull();
    await act(async () => gate!.resolve());
    expect(state()).toBe('off');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save");
    act(() => { closeTopOverlay(); });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('on: hover pop-out', () => {
  it('opens on hover, stays open while moving into the pop-out, and closes after the leave delay', () => {
    render(<Harness initial={read()} />);
    expect(dialog()).toBeNull();
    hoverOn();
    expect(dialog()).not.toBeNull();
    // the pop-out is a descendant of the hover container, and its wrapper bridges the gap below the button
    expect(button().parentElement!.contains(dialog())).toBe(true);
    expect(dialog()!.parentElement!.className).toContain('pt-2');
    hoverOff();
    act(() => { jest.advanceTimersByTime(HOVER_LEAVE_MS - 20); });
    hoverOn(); // crossed into the pop-out within the delay: no flicker
    act(() => { jest.advanceTimersByTime(HOVER_LEAVE_MS * 2); });
    expect(dialog()).not.toBeNull();
    hoverOff();
    act(() => { jest.advanceTimersByTime(HOVER_LEAVE_MS + 10); });
    expect(dialog()).toBeNull();
  });

  it('does not open on hover while unread', () => {
    render(<Harness />);
    hoverOn();
    expect(dialog()).toBeNull();
  });

  it('ignores touch-emulated hover', () => {
    render(<Harness initial={read()} />);
    fireEvent.pointerEnter(button().parentElement!, { pointerType: 'touch' });
    expect(dialog()).toBeNull();
  });

  it('a mouse click on the on button does nothing (no un-check, no toggle)', () => {
    render(<Harness initial={read(3)} />);
    fireEvent.pointerDown(button(), { pointerType: 'mouse' });
    fireEvent.click(button(), { detail: 1 });
    expect(state()).toBe('rated');
    expect(dialog()).toBeNull();
    hoverOn();
    fireEvent.click(button(), { detail: 1 });
    expect(dialog()).not.toBeNull(); // still the hover pop-out, not toggled shut
    expect(state()).toBe('rated');
  });

  it('keyboard Enter/Space (click with detail 0) opens and closes the pop-out on a read book', () => {
    render(<Harness initial={read()} />);
    fireEvent.keyDown(button(), { key: 'Enter' });
    fireEvent.click(button(), { detail: 0 });
    expect(dialog()).not.toBeNull();
    fireEvent.click(button(), { detail: 0 });
    expect(dialog()).toBeNull();
    expect(state()).toBe('read'); // never un-read by this
  });

  it('a touch tap opens the pop-out and a second tap closes it', () => {
    render(<Harness initial={read()} />);
    fireEvent.pointerDown(button(), { pointerType: 'touch' });
    fireEvent.click(button(), { detail: 1 });
    expect(dialog()).not.toBeNull();
    fireEvent.pointerDown(button(), { pointerType: 'touch' });
    fireEvent.click(button(), { detail: 1 });
    expect(dialog()).toBeNull();
  });

  it('Escape closes it, returns focus to the button, and does not reopen', () => {
    render(<Harness initial={read()} />);
    fireEvent.click(button(), { detail: 0 });
    screen.getByRole('radio', { name: '2 stars' }).focus();
    act(() => { closeTopOverlay(); });
    expect(dialog()).toBeNull();
    expect(button()).toHaveFocus();
    expect(dialog()).toBeNull();
  });

  it('closes on an outside mousedown', () => {
    render(<Harness initial={read()} />);
    hoverOn();
    fireEvent.mouseDown(document.body);
    expect(dialog()).toBeNull();
  });
});

describe('rating actions', () => {
  it('a star saves the rating and swaps the check for N★', async () => {
    render(<Harness initial={read()} />);
    hoverOn();
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: '5 stars' })); });
    expect(state()).toBe('rated');
    expect(button()).toHaveTextContent('5★');
    expect(screen.getByRole('radio', { name: '5 stars' })).toBeChecked();
  });

  it('Clear rating clears it and returns to book + check, still read', async () => {
    render(<Harness initial={read(4)} />);
    hoverOn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear rating' })); });
    expect(state()).toBe('read');
    expect(button().querySelector('[data-read-icon="check"]')).not.toBeNull();
    expect(dialog()).not.toBeNull();
  });

  it('Not read returns to the off state and closes the pop-out', async () => {
    render(<Harness initial={read(4)} />);
    hoverOn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not read' })); });
    expect(state()).toBe('off');
    expect(button()).toHaveAttribute('aria-pressed', 'false');
    expect(dialog()).toBeNull();
  });
});

describe('slot states', () => {
  it('shows the teaser button in the same box when signed out', () => {
    render(<Harness slot="teaser" />);
    const b = screen.getByRole('button', { name: "I've read After Moses" });
    expect(b.className).toContain('h-5');
    expect(b.querySelector('[data-read-icon="check"]')).not.toBeNull();
  });
});
