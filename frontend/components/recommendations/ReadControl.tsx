'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Star } from 'lucide-react';
import type { RecNode } from '@/lib/recommendations';
import { ReservedSlot } from './ReservedSlot';
import { TeaserPopover } from './TeaserPopover';
import { useReadingList } from './ReadingListContext';
import { useOverlay } from './useOverlay';
import { ReadIcon, READ_BTN_CLASS, READ_BTN_OFF, READ_BTN_ON } from './ReadIcon';

/** How long the pointer may be off the button + pop-out before a hover-opened pop-out closes. */
export const HOVER_LEAVE_MS = 150;

/** The one rating pop-out that is showing right now; opening another closes it, so two are never visible together. */
let activePopout: (() => void) | null = null;

/** True when the browser would draw a keyboard focus ring on this element (never for a mouse click focus). */
const focusVisible = (el: Element) => {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false; // engines without :focus-visible: stay closed rather than guess
  }
};

/**
 * "I've read this" with a 1-5 star control (PRD 17, 9.9.0 A). Lives in the reserved slot of a book card.
 * The button has three looks: book + check (unread), book + check in the "on" colours (read), book + N★ (read and rated).
 * Off -> on is one click and opens the rating pop-out at once (the optimistic list update makes the book read in the same
 * render, so the pop-out never waits for the server). Once on, the pop-out opens on hover; a mouse click on the on button
 * does nothing, so a read book can't be un-read by accident. A pop-out a mouse opened closes when the pointer leaves; one
 * opened by touch or the keyboard (Enter/Space, or Tab focus onto a read book) stays until dismissed. Only one is visible at once.
 * Needs the node's immutable `uid` (tables mode); without one the slot stays empty.
 */
export function ReadControl({ node }: { node: RecNode }) {
  const rl = useReadingList();
  const [open, setOpen] = useState(false); // opened by click / keyboard / touch
  const [hover, setHover] = useState(false); // opened by a mouse hovering the button or the pop-out
  const [error, setError] = useState('');
  const [alignLeft, setAlignLeft] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>();
  const lastPointer = useRef('mouse');

  const uid = node.uid;
  const item = uid && rl ? rl.byUid.get(uid) : undefined;
  const isRead = !!item;
  // A failed first mark rolls the book back to unread; the pop-out then stays just long enough to say so.
  const visible = (isRead && (open || hover)) || (!isRead && !!error);

  const skipFocusOpen = useRef(false);
  const focusOpened = useRef(false); // the pop-out was opened by Tab focus and no key has been pressed on the button since
  const dismiss = useCallback((restoreFocus = false) => {
    clearTimeout(leaveTimer.current);
    focusOpened.current = false;
    setOpen(false);
    setHover(false);
    setError('');
    if (restoreFocus && panel.current?.contains(document.activeElement)) {
      skipFocusOpen.current = true; // putting focus back after Escape must not reopen the pop-out
      btn.current?.focus();
      skipFocusOpen.current = false;
    }
  }, []);

  // Escape is handled by the explorer's single ordered handler (PRD 17, D21), through the overlay stack.
  useOverlay(visible, () => dismiss(true));
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  // One pop-out at a time: when this one shows, the one that was showing closes.
  useEffect(() => {
    if (!visible) return;
    const self = () => dismiss();
    if (activePopout && activePopout !== self) activePopout();
    activePopout = self;
    return () => {
      if (activePopout === self) activePopout = null;
    };
  }, [visible, dismiss]);
  useEffect(() => {
    if (!visible) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && dismiss();
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [visible, dismiss]);
  // Keep the pop-out inside the viewport: it hangs off the button's right edge, so flip it when that would run off the left.
  useLayoutEffect(() => {
    if (!visible || !panel.current) return;
    const r = panel.current.getBoundingClientRect();
    if (r.width > 0 && r.left < 8) setAlignLeft(true);
  }, [visible]);

  if (!rl) return null;
  const state = !uid && rl.slot === 'control' ? 'empty' : rl.slot;
  const archived = item?.node?.status === 'archived';

  const run = async (fn: () => Promise<void>) => {
    setError('');
    try {
      await fn();
    } catch (err: any) {
      setError(err?.response?.status === 409 ? 'This book is no longer in the graph.' : "Couldn't save. Try again.");
    }
  };

  const onClick = () => {
    if (!isRead) {
      // Open before awaiting: mark() flips the list optimistically in this same tick, so the pop-out shows immediately.
      // A mouse click opens it the hover way (it closes when the pointer leaves); touch and keyboard open it until dismissed.
      if (lastPointer.current === 'mouse') setHover(true);
      else setOpen(true);
      void run(async () => {
        try {
          await rl.mark(node);
        } catch (err) {
          setOpen(false);
          setHover(false);
          throw err;
        }
      });
      return;
    }
    // On: a mouse click is a no-op (hover owns the pop-out). Keyboard (detail 0) and touch toggle what is actually showing.
    if (lastPointer.current === 'touch' || lastPointer.current === 'key') {
      if (visible && focusOpened.current && lastPointer.current === 'key') {
        // Tab opened this pop-out; the first Enter/Space means "let me rate", so move into it instead of closing it.
        focusOpened.current = false;
        const target = panel.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"], [role="radio"]');
        target?.focus();
      } else if (visible) dismiss();
      else setOpen(true);
    }
  };

  // Tabbing onto a read book's button opens the pop-out (keyboard only: a mouse focus has no :focus-visible).
  const onFocus = (e: FocusEvent<HTMLButtonElement>) => {
    if (!isRead || skipFocusOpen.current || visible) return;
    if (focusVisible(e.currentTarget)) {
      focusOpened.current = true;
      setOpen(true);
    }
  };

  const hoverIn = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch') return;
    clearTimeout(leaveTimer.current);
    if (isRead) setHover(true);
  };
  const hoverOut = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch') return;
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      // Keyboard focus inside the pop-out keeps it open (it becomes a keyboard-opened pop-out).
      const a = document.activeElement;
      if (a && panel.current?.contains(a) && focusVisible(a)) setOpen(true);
      setHover(false);
    }, HOVER_LEAVE_MS);
  };
  const onBlur = (e: FocusEvent) => {
    if (!box.current?.contains(e.relatedTarget as Node | null) && e.relatedTarget) {
      focusOpened.current = false;
      setOpen(false);
    }
  };

  const label = isRead ? `You've read ${node.name}${item?.rating ? `, rated ${item.rating} of 5` : ''}. Open rating` : `I've read ${node.name}`;

  return (
    <ReservedSlot state={state}>
      {state === 'teaser' && <TeaserPopover signInHref={rl.signInHref} registerHref={rl.registerHref} label={`I've read ${node.name}`} />}
      {state === 'control' && (
        <span ref={box} className="relative inline-flex" onPointerEnter={hoverIn} onPointerLeave={hoverOut} onBlur={onBlur}>
          <button
            ref={btn}
            type="button"
            aria-label={label}
            aria-pressed={isRead}
            aria-haspopup="dialog"
            aria-expanded={isRead ? visible : false}
            data-read-state={!isRead ? 'off' : item?.rating ? 'rated' : 'read'}
            onPointerDown={(e) => { lastPointer.current = e.pointerType === 'touch' ? 'touch' : 'mouse'; }}
            onKeyDown={() => { lastPointer.current = 'key'; }}
            onFocus={onFocus}
            onClick={(e) => {
              // detail 0 = a click synthesised by Enter/Space (or assistive tech), not a real pointer press
              if (e.detail === 0) lastPointer.current = 'key';
              onClick();
            }}
            className={`${READ_BTN_CLASS} ${isRead ? READ_BTN_ON : READ_BTN_OFF}`}
          >
            <ReadIcon rating={item?.rating ?? null} />
          </button>
          {visible && (
            // The wrapper's top padding is the hover bridge: it belongs to the same hover container as the button.
            <div ref={panel} className={`absolute top-full z-50 pt-2 ${alignLeft ? 'left-0' : 'right-0'}`}>
              <div role="dialog" aria-label={isRead ? `Rate ${node.name}` : `Couldn't mark ${node.name}`} className="w-56 max-w-[calc(100vw-1rem)] rounded-lg border border-border bg-background p-3 text-left text-xs shadow-lg">
                {isRead && (
                  <>
                    {archived && <p className="mb-2 text-text-muted">No longer in the graph{item?.node?.archived_in_wave ? ` (removed in wave ${item.node.archived_in_wave})` : ''}.</p>}
                    <div role="radiogroup" aria-label="Your rating" className="flex gap-1">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          type="button"
                          role="radio"
                          aria-checked={item?.rating === n}
                          aria-label={`${n} star${n === 1 ? '' : 's'}`}
                          onClick={() => void run(() => rl.setRating(node, n))}
                          className="inline-flex h-11 w-9 items-center justify-center rounded focus:outline-none focus:ring-2 focus:ring-accent/60"
                        >
                          <Star className={`h-5 w-5 ${item?.rating && n <= item.rating ? 'fill-accent text-accent' : 'text-text-muted'}`} aria-hidden />
                        </button>
                      ))}
                    </div>
                    <div className="mt-1 flex justify-between">
                      <button type="button" onClick={() => void run(() => rl.setRating(node, null))} className="text-accent hover:underline disabled:opacity-50" disabled={!item?.rating}>Clear rating</button>
                      <button type="button" onClick={() => void run(async () => {
                        // The pop-out unmounts with the optimistic update; hand focus back to the read button first, without reopening.
                        if (panel.current?.contains(document.activeElement)) {
                          skipFocusOpen.current = true;
                          btn.current?.focus();
                          skipFocusOpen.current = false;
                        }
                        await rl.remove(node);
                        dismiss();
                      })} className="text-accent hover:underline">Not read</button>
                    </div>
                  </>
                )}
                {error && <p role="alert" className={isRead ? 'mt-2 text-red-500' : 'text-red-500'}>{error}</p>}
              </div>
            </div>
          )}
        </span>
      )}
    </ReservedSlot>
  );
}
