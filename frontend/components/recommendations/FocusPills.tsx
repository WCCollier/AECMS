'use client';

import { useRef, type KeyboardEvent } from 'react';
import { FOCUS_PILLS, type FocusPill } from '@/lib/readingList/focusSets';

interface Props {
  value: FocusPill;
  counts: Record<FocusPill, number>;
  onChange: (p: FocusPill) => void;
}

/**
 * The segmented pill slider, shown only while Focus is on (PRD 17, 10.1): one track, four mutually exclusive segments. A radiogroup with a roving tabindex and arrow keys;
 * zero-count pills are disabled. Below 640 px the labels shorten and the track sits on its own right-aligned row under Focus.
 */
export function FocusPills({ value, counts, onChange }: Props) {
  const refs = useRef<Partial<Record<FocusPill, HTMLButtonElement | null>>>({});
  const enabled = FOCUS_PILLS.filter((p) => counts[p.id] > 0);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(e.key) || enabled.length === 0) return;
    e.preventDefault();
    const i = Math.max(0, enabled.findIndex((p) => p.id === value));
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? enabled.length - 1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % enabled.length : (i - 1 + enabled.length) % enabled.length;
    const target = enabled[next].id;
    onChange(target);
    refs.current[target]?.focus();
  };

  return (
    // Below sm: its own full-width row, right-aligned under the Focus button. From sm up: a track attached to the left of
    // Focus (the -mr cancels the header's gap; the track drops its right edge and Focus its left rounding).
    <div className="order-last flex basis-full justify-end sm:order-none sm:-mr-[7px] sm:basis-auto">
      <div
        role="radiogroup"
        aria-label="Focus view"
        data-testid="focus-pills"
        onKeyDown={onKeyDown}
        className="inline-flex max-w-full gap-0.5 overflow-x-auto overscroll-x-contain rounded-md border border-border bg-surface p-0.5 sm:rounded-r-none sm:border-r-0"
        style={{ scrollbarWidth: 'none' }}
      >
        {FOCUS_PILLS.map((p) => {
          const count = counts[p.id];
          const checked = value === p.id;
          return (
            <button
              key={p.id}
              ref={(el) => { refs.current[p.id] = el; }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={`${p.label}, ${count}`}
              disabled={count === 0}
              tabIndex={checked ? 0 : -1}
              onClick={() => onChange(p.id)}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-1 whitespace-nowrap rounded px-3 text-xs font-medium leading-[18px] transition-colors focus:outline-none focus:ring-2 focus:ring-accent/60 sm:min-h-[22px] sm:px-2.5 sm:leading-[22px] ${
                checked ? 'bg-accent text-white shadow-sm' : count === 0 ? 'cursor-not-allowed text-text-muted opacity-40' : 'text-text hover:bg-accent/10'
              }`}
            >
              <span aria-hidden className="sm:hidden">{p.short}</span>
              <span aria-hidden className="hidden sm:inline">{p.label}</span>
              <span aria-hidden className={checked ? 'text-white/90' : 'text-text-muted'}>{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
