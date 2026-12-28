'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { RecNode } from '@/lib/recommendations';
import { sourceLinkModel } from '@/lib/recommendations';
import { SCORING, type ReadFilter } from '@/lib/readingList/scoring';
import { useReadingList } from './ReadingListContext';
import { TEASER_COPY } from './TeaserPopover';
import { FuzzyReview } from './FuzzyReview';

const FILTERS: [ReadFilter, string][] = [['liked', 'Liked 4–5★'], ['all', 'All read'], ['unrated', 'Unrated']];
const PANEL_MIN_H = 'min-h-[360px]';

/** The For You tab: Taste Matches, Next Reads and My Reads, each with visible provenance (PRD 17, 9.8 and 9.9.0 A). */
export function ForYouPanel({ nodeById, onPin }: { nodeById: Map<string, RecNode>; onPin: (id: string) => void }) {
  const rl = useReadingList();
  const [more, setMore] = useState(false);
  if (!rl) return null;

  if (rl.forYou === 'teaser') {
    return (
      <div role="tabpanel" aria-label="For You" className={`${PANEL_MIN_H} rounded-xl border border-border bg-surface p-5 text-sm`}>
        <p>{TEASER_COPY}</p>
        <p className="mt-3 flex gap-4">
          <Link href={rl.signInHref} className="font-medium text-accent hover:underline">Sign in</Link>
          <Link href={rl.registerHref} className="font-medium text-accent hover:underline">Create account</Link>
        </p>
      </div>
    );
  }
  if (rl.forYou !== 'ready' || !rl.list || !rl.scoring) {
    return <div role="tabpanel" aria-label="For You" aria-busy="true" className={`${PANEL_MIN_H} animate-pulse rounded-xl border border-border bg-surface`} />;
  }

  const s = rl.scoring;
  const matches = more ? s.matchesMore : s.matches;
  const header = (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div role="radiogroup" aria-label="Which of my books to use" className="flex flex-wrap gap-1.5">
        {FILTERS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={rl.filter === id}
            onClick={() => rl.setFilter(id)}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium ${rl.filter === id ? 'border-accent bg-accent text-white' : 'border-border bg-surface hover:border-accent/50'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <button type="button" onClick={() => rl.setImportOpen(true)} className="rounded-md border border-border bg-surface px-3 py-1 text-xs font-medium hover:border-accent/50">
        Import from Goodreads
      </button>
    </div>
  );

  const review = rl.review.length > 0 && <FuzzyReview rows={rl.review} nodeById={nodeById} onResolve={rl.resolveReview} title="Is this the same book?" />;

  if (s.state === 'needs_more') {
    return (
      <div role="tabpanel" aria-label="For You" className={PANEL_MIN_H}>
        {header}
        {review}
        <p className="rounded-xl border border-border bg-surface p-5 text-sm">
          Mark a few more books you&apos;ve read. Tap the check on a book card, or import your Goodreads list, and we&apos;ll find the reviewers who share your taste.
        </p>
      </div>
    );
  }

  const name = (id: string) => nodeById.get(id)?.name ?? id;
  return (
    <div role="tabpanel" aria-label="For You" className={PANEL_MIN_H}>
      {header}
      {review}
      {s.fallback && (
        <p className="mb-4 rounded-lg border border-border bg-surface px-3 py-2 text-xs" role="status">
          Using your liked and unrated books, because you have fewer than two rated 4★ or higher.{' '}
          <button type="button" className="text-accent hover:underline" onClick={() => rl.setFilter('all')}>Change</button>
        </p>
      )}

      <section aria-label="Taste matches" className="mb-6">
        <h2 className="mb-2 border-b border-border pb-1.5 text-base font-bold">Taste Matches</h2>
        {s.matches.length === 0 ? (
          <p className="text-sm text-text-muted">No close matches yet. Rate more books 4★ or higher, or switch to All read.</p>
        ) : (
          <>
            {s.matches.length === 1 && <p className="mb-1 text-xs text-text-muted">More read books sharpen this.</p>}
            <ul className="space-y-2">
              {matches.map((m) => (
                <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
                  <span>
                    <strong>{m.name}</strong>{' '}
                    <span className="text-xs text-text-muted">recommended {m.supporting.slice(0, 2).map((x) => x.name).join(' & ')}{m.supporting.length > 2 ? ` and ${m.supporting.length - 2} more of yours` : ''}</span>
                  </span>
                  <button type="button" onClick={() => onPin(m.id)} className="shrink-0 rounded border border-border px-1.5 text-[11px] leading-[18px] text-text-muted hover:border-accent/50">Pin</button>
                </li>
              ))}
            </ul>
            {s.matchesAll.length > SCORING.CAPS.matches && (
              <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} className="mt-2 text-xs text-accent hover:underline">
                {more ? 'Show fewer' : 'Show more'}
              </button>
            )}
          </>
        )}
      </section>

      <section aria-label="Next reads" className="mb-6">
        <h2 className="mb-2 border-b border-border pb-1.5 text-base font-bold">Next Reads</h2>
        {s.nextReads.length === 0 ? (
          <p className="text-sm text-text-muted">Nothing to suggest yet.</p>
        ) : (
          <ul className="space-y-2">
            {s.nextReads.map((r) => {
              const src = sourceLinkModel(r.provenance.vouchers[0].edge);
              return (
                <li key={r.id} className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
                  <div className="flex items-baseline justify-between gap-2">
                    <strong>{name(r.id)}</strong>
                    <button type="button" onClick={() => onPin(r.id)} className="shrink-0 rounded border border-border px-1.5 text-[11px] leading-[18px] text-text-muted hover:border-accent/50">Pin</button>
                  </div>
                  <p className="text-xs text-text-muted">
                    {r.provenance.text}{' '}
                    {src.primary && (
                      <a href={src.primary.href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-accent hover:underline">{src.primary.label}</a>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="My reads">
        <h2 className="mb-2 border-b border-border pb-1.5 text-base font-bold">My Reads ({s.myReads.length})</h2>
        <ul className="flex flex-wrap gap-1.5">
          {s.myReads.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onPin(r.id)} className="rounded-md border border-border bg-surface px-2 py-1 text-xs hover:border-accent/50">
                {r.name}{r.rating ? ` · ${r.rating}★` : ''}
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-text-muted">
          <Link href="/account/reading-list" className="text-accent hover:underline">Manage my reading list</Link>
        </p>
      </section>
    </div>
  );
}
