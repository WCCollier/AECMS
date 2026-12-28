'use client';

import { useRef, type KeyboardEvent } from 'react';
import { FOCUS_PILLS, type FocusPill } from '@/lib/readingList/focusSets';

interface Props {
  value: FocusPill;
  counts: Record<FocusPill, number>;
  onChange: (p: FocusPill) => void;
}

/**
 * The graded pill strip, shown only while Focus is on (PRD 17, 10.1). A radiogroup with a roving tabindex and arrow keys;
 * zero-count pills are disabled. Below 640 px the labels shorten and the strip scrolls sideways inside the drawer.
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
    <div
      role="radiogroup"
      aria-label="Focus view"
      data-testid="focus-pills"
      onKeyDown={onKeyDown}
      className="flex gap-1.5 overflow-x-auto overscroll-x-contain border-b border-border/60 px-4 py-1"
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
            className={`inline-flex min-h-[44px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-3 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-accent/60 sm:min-h-[32px] ${
              checked ? 'border-accent bg-accent text-white' : count === 0 ? 'border-border/50 bg-surface text-text-muted opacity-50' : 'border-border bg-surface hover:border-accent/50'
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
