'use client';

import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Star } from 'lucide-react';
import type { RecNode } from '@/lib/recommendations';
import { ReservedSlot } from './ReservedSlot';
import { TeaserPopover } from './TeaserPopover';
import { useReadingList } from './ReadingListContext';
import { useOverlay } from './useOverlay';
import { ReadIcon, READ_BTN_CLASS, READ_BTN_OFF, READ_BTN_ON } from './ReadIcon';

/** How long the pointer may be off the button + pop-out before a hover-opened pop-out closes. */
export const HOVER_LEAVE_MS = 150;

/**
 * "I've read this" with a 1-5 star control (PRD 17, 9.9.0 A). Lives in the reserved slot of a book card.
 * The button has three looks: book + check (unread), book + check in the "on" colours (read), book + N★ (read and rated).
 * Off -> on is one click and opens the rating pop-out at once (the optimistic list update makes the book read in the same
 * render, so the pop-out never waits for the server). Once on, the pop-out opens on hover; a mouse click on the on button
 * does nothing, so a read book can't be un-read by accident. Keyboard and touch activation still toggle it open.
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

  const dismiss = (restoreFocus = false) => {
    clearTimeout(leaveTimer.current);
    setOpen(false);
    setHover(false);
    setError('');
    if (restoreFocus && panel.current?.contains(document.activeElement)) btn.current?.focus();
  };

  // Escape is handled by the explorer's single ordered handler (PRD 17, D21), through the overlay stack.
  useOverlay(visible, () => dismiss(true));
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  useEffect(() => {
    if (!visible) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && dismiss();
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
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
      setOpen(true);
      void run(async () => {
        try {
          await rl.mark(node);
        } catch (err) {
          setOpen(false);
          throw err;
        }
      });
      return;
    }
    // On: a mouse click is a no-op (hover owns the pop-out). Keyboard (detail 0) and touch still toggle it.
    if (lastPointer.current === 'touch' || lastPointer.current === 'key') setOpen((v) => !v);
  };

  const hoverIn = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch') return;
    clearTimeout(leaveTimer.current);
    if (isRead) setHover(true);
  };
  const hoverOut = (e: ReactPointerEvent) => {
    if (e.pointerType === 'touch') return;
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => setHover(false), HOVER_LEAVE_MS);
  };
  const onBlur = (e: FocusEvent) => {
    if (!box.current?.contains(e.relatedTarget as Node | null) && e.relatedTarget) setOpen(false);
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
                      <button type="button" onClick={() => void run(async () => { await rl.remove(node); dismiss(); })} className="text-accent hover:underline">Not read</button>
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
