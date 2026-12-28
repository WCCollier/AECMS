'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Star } from 'lucide-react';
import type { RecNode } from '@/lib/recommendations';
import { ReservedSlot } from './ReservedSlot';
import { TeaserPopover } from './TeaserPopover';
import { useReadingList } from './ReadingListContext';

/**
 * "I've read this" with a 1-5 star control (PRD 17, 9.9.0 A). Lives in the reserved slot of a book card.
 * Marking read is one tap; the rating control is a popover anchored to the button, so card height never changes.
 * Needs the node's immutable `uid` (tables mode); without one the slot stays empty.
 */
export function ReadControl({ node }: { node: RecNode }) {
  const rl = useReadingList();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  if (!rl) return null;
  const state = !node.uid && rl.slot === 'control' ? 'empty' : rl.slot;
  const item = node.uid ? rl.byUid.get(node.uid) : undefined;
  const isRead = !!item;
  const archived = item?.node?.status === 'archived';

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err: any) {
      setError(err?.response?.status === 409 ? 'This book is no longer in the graph.' : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ReservedSlot state={state}>
      {state === 'teaser' && <TeaserPopover signInHref={rl.signInHref} registerHref={rl.registerHref} label={`I've read ${node.name}`} />}
      {state === 'control' && (
        <span ref={box} className="contents">
          <button
            type="button"
            aria-label={isRead ? `You've read ${node.name}${item?.rating ? `, rated ${item.rating} of 5` : ''}. Open rating` : `I've read ${node.name}`}
            aria-pressed={isRead}
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={busy}
            onClick={() => (isRead ? setOpen((v) => !v) : void run(async () => { await rl.mark(node); setOpen(true); }))}
            className={`inline-flex h-11 w-11 flex-col items-center justify-center rounded-md border text-[10px] leading-none focus:outline-none focus:ring-2 focus:ring-accent/60 ${
              isRead ? 'border-accent bg-accent text-white' : 'border-border text-text-muted hover:border-accent/50'
            }`}
          >
            <Check className="h-4 w-4" aria-hidden />
            {isRead && item?.rating ? <span aria-hidden>{item.rating}★</span> : null}
          </button>
          {open && isRead && (
            <div role="dialog" aria-label={`Rate ${node.name}`} className="absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border border-border bg-background p-3 text-left text-xs shadow-lg">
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
                <button type="button" onClick={() => void run(() => rl.setRating(node, null))} className="text-accent hover:underline" disabled={!item?.rating}>Clear rating</button>
                <button type="button" onClick={() => void run(async () => { await rl.remove(node); setOpen(false); })} className="text-accent hover:underline">Not read</button>
              </div>
              {error && <p role="alert" className="mt-2 text-red-500">{error}</p>}
            </div>
          )}
        </span>
      )}
    </ReservedSlot>
  );
}
