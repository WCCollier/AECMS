'use client';

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FOCUS_PILLS, type FocusPill } from '@/lib/readingList/focusSets';

interface Props {
  value: FocusPill;
  counts: Record<FocusPill, number>;
  onChange: (p: FocusPill) => void;
  /** Joined to the left of the Focus button (square left edge, fully rounded right end, same height as the track); otherwise a free-standing pill. */
  attached?: boolean;
}

/**
 * Focus button + segmented pills as one right-aligned control (PRD 17, 10.1). The DOM order is Focus then pills, laid out
 * right-to-left with wrapping: while both fit on a row the pills sit attached to the left of Focus; when they don't, the pills
 * wrap to a row of their own directly under Focus, still right-aligned. `stacked` is measured (the pills sit lower than
 * Focus), and each child restyles its joint from it, so no breakpoint has to guess how wide the rest of the header is.
 */
export function FocusGroup({ toggle, pills }: { toggle: (attached: boolean) => ReactNode; pills: ((attached: boolean) => ReactNode) | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !pills) return;
    const measure = () => {
      const t = el.querySelector('[data-focus-slot]');
      const p = el.querySelector('[data-testid="focus-pills"]');
      if (t && p) setStacked(p.getBoundingClientRect().top > t.getBoundingClientRect().top + 1);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [!!pills]); // eslint-disable-line react-hooks/exhaustive-deps

  const attached = !!pills && !stacked;
  return (
    <div ref={box} data-testid="focus-group" data-stacked={pills ? stacked : undefined} className={`flex flex-row-reverse flex-wrap gap-y-1 ${attached ? 'items-stretch' : 'items-center'}`}>
      {toggle(attached)}
      {pills?.(attached)}
    </div>
  );
}

/**
 * The segmented pill slider, shown only while Focus is on (PRD 17, 10.1): one track, four mutually exclusive segments. A radiogroup with a roving tabindex and arrow keys;
 * zero-count pills are disabled. Below 640 px the labels shorten and the targets grow to 40 px.
 */
export function FocusPills({ value, counts, onChange, attached = false }: Props) {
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
    <div
      role="radiogroup"
      aria-label="Focus view"
      data-testid="focus-pills"
      data-attached={attached}
      onKeyDown={onKeyDown}
      // A pill-shaped track. Attached: its right end is squared and borderless so it meets Focus's left edge.
      className={`inline-flex max-w-full gap-0.5 overflow-x-auto overscroll-x-contain border border-border bg-surface p-px sm:p-0.5 ${attached ? 'rounded-l-full rounded-r-none border-r-0' : 'rounded-full'}`}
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
              className={`inline-flex min-h-[40px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium leading-[18px] transition-colors focus:outline-none focus:ring-2 focus:ring-accent/60 sm:min-h-[22px] sm:px-2.5 sm:leading-[22px] ${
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
  );
}
