'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { SlotState } from './ReadingListContext';
import { TEASER_COPY } from './TeaserPopover';
import { useOverlay } from './useOverlay';

export const FOCUS_SLOT_CLASS = 'relative inline-flex shrink-0';

interface Props {
  /** The reading list's slot state: only `teaser` and `control` are visible; the others keep the reserved box empty. */
  slot: SlotState;
  /** Signed in with at least one active, in-graph, matched book. */
  eligible: boolean;
  pressed: boolean;
  onToggle: () => void;
  signInHref: string;
  registerHref: string;
  /** For the "Import to start" prompt: what the member's list holds, so the copy can say why nothing is highlighted. */
  hasOnlyOffGraph: boolean;
  onImport: () => void;
  /** The segmented pills are joined to the left of the button, so it squares its left corners. */
  attached?: boolean;
}

const base = 'inline-flex min-w-[44px] items-center justify-center border px-2.5 py-1 text-xs font-medium leading-[18px] focus:outline-none focus:ring-2 focus:ring-accent/60';
// Free-standing: a 44 px touch target on mobile. Attached: stretches to the track's height (the track's 40 px pills are its targets).
const SHAPE_ALONE = 'min-h-[44px] rounded-md sm:min-h-0';
const SHAPE_ATTACHED = 'self-stretch rounded-l-none rounded-r-full pl-2.5 pr-3.5';

/**
 * The Focus toggle, in a fixed-size slot of the sticky drawer header (PRD 17, 9.9.0 and 10.1). The same box is rendered in
 * every state; only visibility, aria-hidden and inert change, so nothing moves when auth or the overlay call resolves.
 * Ineligible clicks open the sign-in teaser (signed out) or the "Import to start" prompt (signed in, nothing to highlight).
 */
export function FocusToggle({ slot, eligible, pressed, onToggle, signInHref, registerHref, hasOnlyOffGraph, onImport, attached = false }: Props) {
  const [prompt, setPrompt] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const visible = slot === 'teaser' || slot === 'control';
  const signedIn = slot === 'control';

  useOverlay(prompt, () => setPrompt(false));
  useEffect(() => {
    if (!prompt) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setPrompt(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [prompt]);
  useEffect(() => {
    if (eligible) setPrompt(false);
  }, [eligible]);

  const hiddenProps = visible ? {} : ({ 'aria-hidden': true, inert: '' } as Record<string, unknown>);
  const usable = signedIn && eligible;

  return (
    <span ref={box} data-focus-slot={slot} className={FOCUS_SLOT_CLASS} style={{ visibility: visible ? 'visible' : 'hidden' }} {...hiddenProps}>
      {visible && (
        <>
          <button
            type="button"
            aria-pressed={usable ? pressed : false}
            aria-disabled={usable ? undefined : true}
            aria-haspopup={usable ? undefined : 'dialog'}
            aria-expanded={usable ? undefined : prompt}
            onClick={() => (usable ? onToggle() : setPrompt((v) => !v))}
            className={`${base} ${attached ? SHAPE_ATTACHED : SHAPE_ALONE} ${usable && pressed ? 'border-accent bg-accent text-white' : usable ? 'border-border bg-surface hover:border-accent/50' : 'border-border bg-surface text-text-muted hover:border-accent/50'}`}
          >
            Focus
          </button>
          {prompt && !usable && (
            <div role="dialog" aria-label={signedIn ? 'Import to start Focus' : 'Sign in to use Focus'} className="absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-border bg-background p-3 text-left text-xs shadow-lg">
              {signedIn ? (
                <>
                  <p className="mb-1 font-semibold">Import to start</p>
                  <p className="mb-2">
                    {hasOnlyOffGraph
                      ? 'None of your saved books are in the graph right now (some were removed from it, or are not matched yet), so there is nothing to highlight. Import your list or mark books you have read.'
                      : 'Focus highlights the books you have read, your taste matches and your next reads. Mark a few books you have read, or import your Goodreads list, to start.'}
                  </p>
                  <button type="button" onClick={() => { setPrompt(false); onImport(); }} className="font-medium text-accent hover:underline">Import from Goodreads</button>
                </>
              ) : (
                <>
                  <p className="mb-2">{TEASER_COPY}</p>
                  <div className="flex gap-3">
                    <Link href={signInHref} className="font-medium text-accent hover:underline">Sign in</Link>
                    <Link href={registerHref} className="font-medium text-accent hover:underline">Create account</Link>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </span>
  );
}
