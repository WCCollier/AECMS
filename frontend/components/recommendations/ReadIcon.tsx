import { BookOpen, Check } from 'lucide-react';

/**
 * The small open-book glyph of the "I've read this" button, in three looks: book + check mark (off and on only differ by the
 * button's colours) and book + "N★" (read and rated). The check and the rating never show together.
 */
export function ReadIcon({ rating = null }: { rating?: number | null }) {
  return (
    <span className="relative inline-flex h-4 w-4 items-center justify-center" aria-hidden data-read-icon={rating ? 'rated' : 'check'}>
      <BookOpen className={`h-4 w-4 ${rating ? 'opacity-40' : 'opacity-90'}`} strokeWidth={1.75} />
      {rating ? (
        <span className="absolute inset-0 flex items-center justify-center text-[9px] font-bold leading-none tracking-tighter">{rating}★</span>
      ) : (
        <Check className="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-[55%]" strokeWidth={3.5} />
      )}
    </span>
  );
}

/** Same box as the Pin/Pinned toggle beside it: 20px high, 6px side padding. */
export const READ_BTN_CLASS =
  'relative inline-flex h-5 shrink-0 items-center justify-center rounded border px-1.5 text-[11px] leading-[18px] before:absolute before:-inset-2 before:content-[""] focus:outline-none focus:ring-1 focus:ring-accent/60';
export const READ_BTN_OFF = 'border-border text-text-muted hover:border-accent/50';
export const READ_BTN_ON = 'border-accent bg-accent text-white';
