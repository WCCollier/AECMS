'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ReadIcon, READ_BTN_CLASS, READ_BTN_OFF } from './ReadIcon';
import { useOverlay } from './useOverlay';

export const TEASER_COPY = "Track what you've read and get personalized picks. Sign in or create a free account.";

/** Signed-out teaser (`on` mode only): the same Pin-sized button, opening a popover with sign-in and register links. */
export function TeaserPopover({ signInHref, registerHref, label = "I've read this" }: { signInHref: string; registerHref: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);

  // Escape is handled by the explorer's single ordered handler (PRD 17, D21), through the overlay stack.
  useOverlay(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <span ref={box} className="contents">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed={false}
        onClick={() => setOpen((v) => !v)}
        className={`${READ_BTN_CLASS} ${READ_BTN_OFF}`}
      >
        <ReadIcon />
      </button>
      {open && (
        <div role="dialog" aria-label="Sign in to track your reading" className="absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-border bg-background p-3 text-left text-xs shadow-lg">
          <p className="mb-2">{TEASER_COPY}</p>
          <div className="flex gap-3">
            <Link href={signInHref} className="font-medium text-accent hover:underline">Sign in</Link>
            <Link href={registerHref} className="font-medium text-accent hover:underline">Create account</Link>
          </div>
        </div>
      )}
    </span>
  );
}
