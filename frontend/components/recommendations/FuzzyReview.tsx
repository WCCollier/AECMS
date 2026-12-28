'use client';

import type { RecNode } from '@/lib/recommendations';
import type { Matched } from '@/lib/readingList/importFlow';

/**
 * "Is this the same book?" Confirm / Not this / Skip per row. Nothing applies without a click, and a
 * confirmation is only ever the member's own: it never feeds global identifiers or aliases.
 */
export function FuzzyReview({
  rows, nodeById, onResolve, onSkip, title,
}: {
  rows: Matched[];
  nodeById: Map<string, RecNode>;
  onResolve: (row: Matched, uid: string | 'none') => void | Promise<void>;
  /** Optional: a Skip button that leaves the row undecided and hides it from this list. */
  onSkip?: (row: Matched) => void;
  title: string;
}) {
  const byUid = new Map([...nodeById.values()].filter((n) => n.uid).map((n) => [n.uid as string, n]));
  const nameOf = (uid: string, slug: string) => byUid.get(uid)?.name ?? nodeById.get(slug)?.name ?? slug;
  return (
    <section aria-label="Needs review" className="mb-5 rounded-xl border border-border bg-surface p-3">
      <h3 className="mb-2 text-sm font-bold">{title} ({rows.length})</h3>
      <ul className="space-y-3">
        {rows.map((row, i) => {
          const candidates = row.outcome.kind === 'fuzzy' || row.outcome.kind === 'ambiguous' ? row.outcome.candidates : [];
          return (
            <li key={`${row.book.title}-${i}`} className="text-sm">
              <p>
                <span className="text-text-muted">Your file:</span> <strong>{row.book.title}</strong> <span className="text-text-muted">by {row.book.author}</span>
              </p>
              <ul className="mt-1 space-y-1">
                {candidates.map((c) => (
                  <li key={c.uid} className="flex flex-wrap items-center gap-2">
                    <span className="text-xs">In the graph: <strong>{nameOf(c.uid, c.slug)}</strong></span>
                    <button type="button" onClick={() => void onResolve(row, c.uid)} className="rounded border border-accent px-2 py-0.5 text-xs text-accent hover:bg-accent/10">Confirm</button>
                  </li>
                ))}
              </ul>
              <div className="mt-1 flex gap-3 text-xs">
                <button type="button" onClick={() => void onResolve(row, 'none')} className="text-accent hover:underline">Not this</button>
                {onSkip && <button type="button" onClick={() => onSkip(row)} className="text-text-muted hover:underline">Skip</button>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
