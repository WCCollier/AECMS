'use client';

import type { MouseEvent, ReactNode } from 'react';
import type { SlotState } from './ReadingListContext';

/**
 * The fixed 30x20 control slot (the size of the Pin button beside it) in a card's action row (PRD 17, 9.9.0). The same element with the same classes is
 * rendered for every viewer in every state, from the first server-rendered paint, so nothing moves when auth or the
 * overlay call resolves. Only `visibility`, `aria-hidden` and `inert` differ: an empty slot is hidden and inert.
 */
export const SLOT_CLASS = 'relative inline-flex h-5 w-[30px] shrink-0 items-center justify-center self-center';

export function ReservedSlot({ state, children }: { state: SlotState; children?: ReactNode }) {
  const visible = state === 'teaser' || state === 'control';
  const hiddenProps = visible ? {} : ({ 'aria-hidden': true, inert: '' } as Record<string, unknown>);
  return (
    <span
      data-rl-slot={state}
      className={SLOT_CLASS}
      style={{ visibility: visible ? 'visible' : 'hidden' }}
      // the card itself pins on click; the slot never does
      onClick={(e: MouseEvent) => e.stopPropagation()}
      {...hiddenProps}
    >
      {visible ? children : null}
    </span>
  );
}
