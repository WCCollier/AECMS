'use client';

import { useMemo, useState } from 'react';
import { EDGE_LABEL, safeHttpsUrl, type RecEdge, type RecNode, type RecShortlistGroup } from '@/lib/recommendations';
import { SourceLinks } from './SourceLinks';

interface Props {
  nodes: RecNode[];
  edges: RecEdge[];
  shortlist?: RecShortlistGroup[];
  onHighlight?: (id: string | null) => void;
}

const STATUS_LABEL: Record<RecNode['indie_status'], string> = {
  indie: 'Indie',
  'small-press': 'Small press',
  'trad-exception': 'Trad exception',
  unknown: 'Unknown',
};

/** Server-rendered (and so crawlable, accessible, usable without scripts) shortlist and full list. */
export function Catalogue({ nodes, edges, shortlist = [], onHighlight }: Props) {
  const [search, setSearch] = useState('');
  const [genre, setGenre] = useState('');
  const [status, setStatus] = useState('');

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const books = useMemo(() => nodes.filter((n) => n.type === 'book'), [nodes]);
  const genres = useMemo(() => [...new Set(books.map((b) => b.genre).filter(Boolean) as string[])].sort(), [books]);

  const visible = books.filter((b) => {
    if (genre && b.genre !== genre) return false;
    if (status && b.indie_status !== status) return false;
    const q = search.trim().toLowerCase();
    return !q || [b.name, b.author, b.genre, b.publisher].some((v) => v?.toLowerCase().includes(q));
  });

  const hl = (id: string | null) => ({
    onMouseEnter: () => onHighlight?.(id),
    onMouseLeave: () => onHighlight?.(null),
    onFocus: () => onHighlight?.(id),
    onBlur: () => onHighlight?.(null),
  });

  return (
    <div>
      {shortlist.length > 0 && (
        <section aria-labelledby="shortlist-heading" className="mb-10">
          <h2 id="shortlist-heading" className="text-2xl font-semibold mb-4">Where to start</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {shortlist.map((g) => (
              <div key={g.reader_type} className="rounded-xl border border-border bg-surface p-4">
                <h3 className="font-semibold">{g.reader_type}</h3>
                {g.blurb && <p className="text-sm text-text-muted">{g.blurb}</p>}
                <ul className="mt-2 space-y-2">
                  {g.items.map((it) => {
                    const n = byId.get(it.node_id);
                    const src = safeHttpsUrl(it.source_url);
                    return (
                      <li key={it.node_id} tabIndex={0} {...hl(it.node_id)} className="text-sm rounded focus:outline-none focus:ring-1 focus:ring-accent/40">
                        <span className="font-medium">{n?.name ?? it.node_id}</span>
                        {n?.author && <span className="text-text-muted"> by {n.author}</span>}
                        <p>{it.why}</p>
                        {it.quote && <blockquote className="border-l-2 border-border pl-2 text-text-muted italic">{it.quote}</blockquote>}
                        {src && (
                          <a href={src} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-xs text-accent hover:underline">
                            Source
                          </a>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="catalogue-heading">
        <h2 id="catalogue-heading" className="text-2xl font-semibold mb-4">All books</h2>
        <div className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
          <input
            type="search"
            aria-label="Search books"
            placeholder="Search title, author, genre"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
          />
          <select aria-label="Genre" value={genre} onChange={(e) => setGenre(e.target.value)} className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm">
            <option value="">All genres</option>
            {genres.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          <select aria-label="Indie status" value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm">
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <p className="mb-2 text-xs text-text-muted" aria-live="polite">{visible.length} of {books.length} books</p>
        <ul className="space-y-4">
          {visible.map((b) => {
            const related = edges.filter((e) => e.to === b.id || e.from === b.id);
            const href = safeHttpsUrl(b.url);
            return (
              <li key={b.id} id={`book-${b.id}`} tabIndex={0} {...hl(b.id)} className="rounded-xl border border-border bg-surface p-4 focus:outline-none focus:ring-1 focus:ring-accent/40">
                <h3 className="font-semibold">
                  {href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" className="hover:text-accent hover:underline">{b.name}</a> : b.name}
                </h3>
                <p className="text-sm text-text-muted">
                  {[b.author && `by ${b.author}`, b.publisher, b.genre, STATUS_LABEL[b.indie_status]].filter(Boolean).join(' · ')}
                </p>
                {b.tone && <p className="text-sm">Tone: {b.tone}</p>}
                {b.cautions && <p className="text-sm text-text-muted">Cautions: {b.cautions}</p>}
                {b.public_note && <p className="text-sm">{b.public_note}</p>}
                {related.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {related.map((e) => {
                      const other = byId.get(e.from === b.id ? e.to : e.from);
                      return (
                        <li key={e.id} className="text-sm">
                          <span>{other?.name ?? 'Unknown'} {EDGE_LABEL[e.relation]}</span>{' '}
                          <SourceLinks edge={e} />
                          {e.public_note && <span className="text-text-muted"> — {e.public_note}</span>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        {visible.length === 0 && <p className="text-sm text-text-muted">No books match.</p>}
      </section>
    </div>
  );
}
