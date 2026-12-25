'use client';

import { useMemo, useState, type KeyboardEvent } from 'react';
import { safeHttpsUrl, type RecEdge, type RecNode, type RecShortlistGroup } from '@/lib/recommendations';
import { SourceLinks } from './SourceLinks';

interface Props {
  nodes: RecNode[];
  edges: RecEdge[];
  shortlist?: RecShortlistGroup[];
  /** The node currently lit in the galaxy (hovered card or pinned). */
  activeId?: string | null;
  /** Card hover/focus: lights the node and spins it to the front. */
  onHover?: (id: string | null) => void;
  /** Card click/tap/Enter: pins or unpins the node. */
  onToggleLock?: (id: string) => void;
}

type Tab = 'shortlist' | 'books' | 'people';

const STATUS_LABEL: Record<RecNode['indie_status'], string> = {
  indie: 'Indie',
  'small-press': 'Small press',
  'trad-exception': 'Trad exception',
  unknown: 'Unknown',
};

const EDGE_WORD: Record<RecEdge['edge_type'], string> = {
  'full-review': 'Review',
  'explicit-recommendation': 'Rec',
  blurb: 'Blurb',
  'passing-mention': 'Mention',
  authorship: 'Author',
};

const field = 'rounded-lg border border-border bg-background px-3 py-1.5 text-sm';

/** Shortlist, all books and authors/reviewers. Rendered on the server too, so it works without scripts. */
export function Catalogue({ nodes, edges, shortlist = [], activeId = null, onHover, onToggleLock }: Props) {
  const [tab, setTab] = useState<Tab>(shortlist.length > 0 ? 'shortlist' : 'books');
  const [search, setSearch] = useState('');
  const [genre, setGenre] = useState('');
  const [status, setStatus] = useState('');

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const books = useMemo(() => nodes.filter((n) => n.type === 'book'), [nodes]);
  const genres = useMemo(() => [...new Set(books.map((b) => b.genre).filter(Boolean) as string[])].sort(), [books]);
  const edgesByNode = useMemo(() => {
    const m = new Map<string, RecEdge[]>();
    for (const e of edges) {
      for (const id of [e.from, e.to]) {
        if (!m.has(id)) m.set(id, []);
        m.get(id)!.push(e);
      }
    }
    return m;
  }, [edges]);
  // Recommendations into a book (authorship is not a recommendation).
  const recsFor = (id: string) => (edgesByNode.get(id) ?? []).filter((e) => e.to === id && e.edge_type !== 'authorship');

  const q = search.trim().toLowerCase();
  const matches = (n: RecNode, extra = '') => !q || [n.name, n.author, n.genre, n.publisher, extra].some((v) => v?.toLowerCase().includes(q));

  const filteredShortlist = useMemo(
    () =>
      shortlist
        .map((g) => ({ ...g, items: g.items.filter((it) => { const n = byId.get(it.node_id); return !!n && matches(n, it.why); }) }))
        .filter((g) => g.items.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shortlist, byId, q],
  );
  const filteredBooks = books
    .filter((b) => (!genre || b.genre === genre) && (!status || b.indie_status === status) && matches(b))
    .sort((a, b) => recsFor(b.id).length - recsFor(a.id).length || a.name.localeCompare(b.name));
  const filteredPeople = nodes
    .filter((n) => n.type !== 'book' && (!q || n.name.toLowerCase().includes(q)))
    .sort((a, b) => (edgesByNode.get(b.id)?.length ?? 0) - (edgesByNode.get(a.id)?.length ?? 0) || a.name.localeCompare(b.name));

  const cardProps = (id: string) => ({
    role: 'button' as const,
    tabIndex: 0,
    'aria-pressed': activeId === id,
    onMouseEnter: () => onHover?.(id),
    onMouseLeave: () => onHover?.(null),
    onFocus: () => onHover?.(id),
    onBlur: () => onHover?.(null),
    onClick: () => onToggleLock?.(id),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onToggleLock?.(id);
      }
    },
    className: `cursor-pointer rounded-xl border p-3 transition-colors focus:outline-none focus:ring-1 focus:ring-accent/40 ${
      activeId === id ? 'border-accent bg-accent/10' : 'border-border bg-surface hover:border-accent/50'
    }`,
  });

  const recLinks = (id: string) => {
    const recs = recsFor(id);
    if (recs.length === 0) return null;
    return (
      <ul className="mt-2 space-y-1" onClick={(e) => e.stopPropagation()}>
        {recs.slice(0, 3).map((e) => (
          <li key={e.id} className="text-xs">
            <span className="text-text-muted">{EDGE_WORD[e.edge_type]} by {byId.get(e.from)?.name.split(' / ')[0] ?? 'Unknown'} </span>
            <SourceLinks edge={e} />
          </li>
        ))}
        {recs.length > 3 && <li className="text-xs text-text-muted">+{recs.length - 3} more</li>}
      </ul>
    );
  };

  const recCount = (id: string) => {
    const n = recsFor(id).length;
    return <span className="whitespace-nowrap text-xs text-text-muted">{n} rec{n === 1 ? '' : 's'}</span>;
  };

  const tabBtn = (id: Tab, label: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => setTab(id)}
      className={`rounded-md border px-3 py-1 text-sm font-medium ${tab === id ? 'border-accent bg-accent text-white' : 'border-border bg-surface hover:border-accent/50'}`}
    >
      {label}
    </button>
  );

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Catalogue view" className="flex flex-wrap gap-2">
          {shortlist.length > 0 && tabBtn('shortlist', `Shortlist (${filteredShortlist.reduce((n, g) => n + g.items.length, 0)})`)}
          {tabBtn('books', `All Books (${filteredBooks.length})`)}
          {tabBtn('people', `Authors & Reviewers (${filteredPeople.length})`)}
        </div>
        <div role="search" className="flex flex-wrap gap-2">
          <input
            type="search"
            aria-label="Search books"
            placeholder="Filter books, authors, genres…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setSearch('')}
            className={`${field} w-64 max-w-full`}
          />
          {tab === 'books' && (
            <>
              <select aria-label="Genre" value={genre} onChange={(e) => setGenre(e.target.value)} className={field}>
                <option value="">All genres</option>
                {genres.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
              <select aria-label="Indie status" value={status} onChange={(e) => setStatus(e.target.value)} className={field}>
                <option value="">All statuses</option>
                {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </>
          )}
        </div>
      </div>

      {tab === 'shortlist' && (
        <div className="space-y-6">
          {filteredShortlist.map((g) => (
            <section key={g.reader_type}>
              <h2 className="mb-1 border-b border-border pb-1.5 text-base font-bold">{g.reader_type}</h2>
              {g.blurb && <p className="mb-2 text-sm text-text-muted">{g.blurb}</p>}
              <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
                {g.items.map((it) => {
                  const n = byId.get(it.node_id)!;
                  const src = safeHttpsUrl(it.source_url);
                  return (
                    <div key={it.node_id} id={`book-${n.id}`} {...cardProps(n.id)}>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-bold">{n.name}</span>
                        {recCount(n.id)}
                      </div>
                      <div className="mt-0.5 text-xs text-text-muted">{[n.author, n.publisher].filter(Boolean).join(' · ')}</div>
                      <p className="mt-2 text-sm">{it.why}</p>
                      {it.quote && <blockquote className="mt-1 border-l-2 border-border pl-2 text-sm italic text-text-muted">{it.quote}</blockquote>}
                      {src && (
                        <a href={src} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={(e) => e.stopPropagation()} className="text-xs text-accent hover:underline">
                          Source
                        </a>
                      )}
                      {recLinks(n.id)}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          {filteredShortlist.length === 0 && <p className="text-sm text-text-muted">No shortlist entries match.</p>}
        </div>
      )}

      {tab === 'books' && (
        <>
          <p className="mb-2 text-xs text-text-muted" aria-live="polite">{filteredBooks.length} of {books.length} books</p>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
            {filteredBooks.map((b) => {
              const href = safeHttpsUrl(b.url);
              return (
                <div key={b.id} id={`book-${b.id}`} {...cardProps(b.id)}>
                  <div className="flex justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                      {href ? (
                        <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={(e) => e.stopPropagation()} className="hover:text-accent hover:underline">{b.name}</a>
                      ) : b.name}
                    </h3>
                    {recCount(b.id)}
                  </div>
                  <p className="mt-0.5 text-xs text-text-muted">
                    {[b.author && `by ${b.author}`, b.publisher, b.genre, STATUS_LABEL[b.indie_status]].filter(Boolean).join(' · ')}
                  </p>
                  {b.tone && <p className="text-xs">Tone: {b.tone}</p>}
                  {b.cautions && <p className="text-xs text-text-muted">Cautions: {b.cautions}</p>}
                  {b.public_note && <p className="text-xs">{b.public_note}</p>}
                  {recLinks(b.id)}
                </div>
              );
            })}
          </div>
          {filteredBooks.length === 0 && <p className="text-sm text-text-muted">No books match.</p>}
        </>
      )}

      {tab === 'people' && (
        <>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
            {filteredPeople.map((n) => {
              const count = edgesByNode.get(n.id)?.length ?? 0;
              return (
                <div key={n.id} id={`person-${n.id}`} {...cardProps(n.id)}>
                  <div className="flex justify-between gap-2">
                    <span className="text-sm font-semibold">{n.name}</span>
                    <span className="text-xs text-text-muted">{n.type === 'reviewer' ? 'Reviewer' : 'Author'}</span>
                  </div>
                  <p className="mt-1 text-xs text-text-muted">{count} connection{count === 1 ? '' : 's'} · hop {n.hop}</p>
                </div>
              );
            })}
          </div>
          {filteredPeople.length === 0 && <p className="text-sm text-text-muted">No one matches.</p>}
        </>
      )}
    </div>
  );
}
