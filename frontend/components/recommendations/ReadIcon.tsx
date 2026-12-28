import { useId } from 'react';

/**
 * The glyph of the "I've read this" button, in two looks: open book + check mark (unread and read differ only by the
 * button's colours) and open book + "N★" (read and rated). The check and the rating never show together.
 *
 * It is one inline SVG, 22x16, drawn 3px wider than the 16px book on each side (negative margins keep the button the
 * same width as Pin/Pinned) so the overlay has room. The overlay sits in a knocked-out hole in the book (a mask), so its
 * strokes never merge with the book's centre line and pages at 16px.
 */
export function ReadIcon({ rating = null }: { rating?: number | null }) {
  const maskId = useId();
  return (
    <svg
      viewBox="0 0 22 16"
      className="-mx-[3px] h-4 w-[22px] shrink-0"
      aria-hidden
      focusable="false"
      data-read-icon={rating ? 'rated' : 'check'}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="22" height="16">
        <rect width="22" height="16" fill="#fff" />
        {rating ? <rect x="1" y="3" width="20" height="10" rx="3" fill="#000" /> : <rect x="5" y="3.5" width="12" height="9" rx="2.5" fill="#000" />}
      </mask>
      <g mask={`url(#${maskId})`}>
        {/* lucide "book-open", scaled 24 -> 16 and centred */}
        <g transform="translate(3 0) scale(0.6667)" strokeWidth={2.25} opacity={rating ? 0.75 : 0.95}>
          <path d="M12 7v14" />
          <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
        </g>
      </g>
      {rating ? (
        <>
          <text x="7" y="11.6" textAnchor="middle" fontSize="10" fontWeight={800} fill="currentColor" stroke="none" style={{ fontFamily: 'inherit' }}>
            {rating}
          </text>
          {/* five-point star, 8px wide, filled */}
          <path d="M15.4 4.2l1.15 2.45 2.65.33-1.95 1.85.5 2.65-2.35-1.3-2.35 1.3.5-2.65-1.95-1.85 2.65-.33z" fill="currentColor" stroke="none" data-rating-star="" />
        </>
      ) : (
        <path d="M7.4 8.3l2.5 2.5 4.7-5.6" strokeWidth={2.3} data-read-check="" />
      )}
    </svg>
  );
}

/** Same box as the Pin/Pinned toggle beside it: 20px high, 6px side padding. */
export const READ_BTN_CLASS =
  'relative inline-flex h-5 shrink-0 items-center justify-center rounded border px-1.5 text-[11px] leading-[18px] before:absolute before:-inset-2 before:content-[""] focus:outline-none focus:ring-1 focus:ring-accent/60';
export const READ_BTN_OFF = 'border-border text-text-muted hover:border-accent/50';
export const READ_BTN_ON = 'border-accent bg-accent text-white';
