'use client';

import { useEffect, useMemo, useRef, useState, type FocusEvent, type MouseEvent } from 'react';
import { EDGE_LABEL, safeHttpsUrl, type RecEdge, type RecNode, type RecShortlistGroup } from '@/lib/recommendations';
import { SourceLinks } from './SourceLinks';
import { useReadingList } from './ReadingListContext';
import { ReadControl } from './ReadControl';
import { ForYouPanel } from './ForYouPanel';
import { SelfBooksPrompt, SelfNodeControl } from './SelfNode';

interface Props {
  nodes: RecNode[];
  edges: RecEdge[];
  shortlist?: RecShortlistGroup[];
  /** The node currently lit in the galaxy (hovered card or pinned). */
  activeId?: string | null;
  /** Card hover/focus: lights the node and spins it to the front. */
  onHover?: (id: string | null) => void;
  /** Card click/tap or the pin button: pins or unpins the node. */
  onToggleLock?: (id: string) => void;
  /** The pinned node; only its card expands to list every connection. */
  pinnedId?: string | null;
  /** A connection row was chosen: pin that node (no toggle). */
  onSelectNode?: (id: string) => void;
  /** Bump `seq` to ask the catalogue to bring `id`'s card into view (switching tab / clearing filters only if hidden). */
  revealRequest?: { id: string; seq: number } | null;
}

type Tab = 'shortlist' | 'books' | 'people' | 'foryou';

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
export function Catalogue({ nodes, edges, shortlist = [], activeId = null, onHover, onToggleLock, pinnedId = null, onSelectNode, revealRequest = null }: Props) {
  // Null while the reading list is off (key unset or `off`): every reading-list element below is then absent,
  // and the markup is exactly what it was before Phase 32 PR 1.
  const rl = useReadingList();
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
    onMouseEnter: () => onHover?.(id),
    onMouseLeave: () => onHover?.(null),
    // Clicking the card body pins it; interactive children stop propagation so they never do.
    onClick: () => onToggleLock?.(id),
    className: `scroll-mt-[var(--rec-scroll-offset,160px)] cursor-pointer rounded-xl border p-3 transition-colors ${
      activeId === id ? 'border-accent bg-accent/10' : 'border-border bg-surface hover:border-accent/50'
    }`,
  });

  /** The real, keyboard-reachable pin control. Focus lights the node, like hover. */
  const pinButton = (n: RecNode, panelScope: string) => {
    const expanded = pinnedId === n.id;
    return (
      <button
        type="button"
        aria-label={`Pin ${n.name}`}
        aria-pressed={expanded}
        aria-expanded={expanded}
        aria-controls={expanded ? `conn-${panelScope}-${n.id}` : undefined}
        onClick={(e: MouseEvent) => { e.stopPropagation(); onToggleLock?.(n.id); }}
        onFocus={(e: FocusEvent<HTMLButtonElement>) => { if (e.target === e.currentTarget) onHover?.(n.id); }}
        onBlur={(e: FocusEvent<HTMLButtonElement>) => { if (e.target === e.currentTarget) onHover?.(null); }}
        className={`shrink-0 rounded border px-1.5 text-[11px] leading-[18px] focus:outline-none focus:ring-1 focus:ring-accent/60 ${
          expanded ? 'border-accent bg-accent text-white' : 'border-border text-text-muted hover:border-accent/50'
        }`}
      >
        {expanded ? 'Pinned' : 'Pin'}
      </button>
    );
  };

  const connections = (n: RecNode, panelScope: string) =>
    pinnedId === n.id ? (
      <ConnectionList id={`conn-${panelScope}-${n.id}`} node={n} edges={edgesByNode.get(n.id) ?? []} byId={byId} onSelectNode={onSelectNode} />
    ) : null;

  const recLinks = (id: string) => {
    if (pinnedId === id) return null; // the expanded list replaces this summary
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

  // A signed-out visitor returning from sign-in lands on `#for-you`.
  useEffect(() => {
    if (rl && typeof window !== 'undefined' && window.location.hash === '#for-you' && rl.forYou !== 'hidden') setTab('foryou');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rl?.forYou]);

  // ---- Reveal: bring a node's card into view, changing the view only if the card is hidden. ----
  const pendingScroll = useRef<string | null>(null);
  const scrollTo = (id: string): boolean => {
    const node = byId.get(id);
    const el = node && document.getElementById(`${node.type === 'book' ? 'book' : 'person'}-${id}`); // first match if shortlisted twice
    if (!el) return false;
    const reduce = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // scroll-margin-top on the card (the explorer's measured drawer height) keeps it clear of the sticky drawer.
    el.scrollIntoView?.({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    return true;
  };

  useEffect(() => {
    if (!revealRequest) return;
    const n = byId.get(revealRequest.id);
    if (!n) return;
    const isBook = n.type === 'book';
    const inShortlist = shortlist.some((g) => g.items.some((it) => it.node_id === n.id));
    const searchOk = (t: Tab, s: string) => {
      if (t === 'foryou') return true;
      const ql = s.trim().toLowerCase();
      if (!ql) return true;
      if (t === 'people') return n.name.toLowerCase().includes(ql);
      const extra = t === 'shortlist' ? shortlist.flatMap((g) => g.items).filter((it) => it.node_id === n.id).map((it) => it.why).join(' ') : '';
      return [n.name, n.author, n.genre, n.publisher, extra].some((v) => v?.toLowerCase().includes(ql));
    };
    const facetsOk = (t: Tab) => t !== 'books' || ((!genre || n.genre === genre) && (!status || n.indie_status === status));
    const holds = (t: Tab) => (t === 'foryou' ? false : t === 'people' ? !isBook : t === 'books' ? isBook : isBook && inShortlist);
    const visible = (t: Tab) => holds(t) && searchOk(t, search) && facetsOk(t);

    // Prefer: where we are, then any other tab where the card is already visible; else clear only what hides it.
    const order = [tab, 'shortlist', 'books', 'people'].filter((t, i, a) => a.indexOf(t) === i) as Tab[];
    let target = order.find(visible);
    let clearSearch = false;
    let clearFacets = false;
    if (!target) {
      target = order.find(holds)!;
      clearSearch = !searchOk(target, search);
      clearFacets = !facetsOk(target);
    }
    const changed = target !== tab || clearSearch || clearFacets;
    if (target !== tab) setTab(target);
    if (clearSearch) setSearch('');
    if (clearFacets) { setGenre(''); setStatus(''); }
    if (changed) pendingScroll.current = n.id;
    else { pendingScroll.current = null; scrollTo(n.id); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealRequest]);

  // Runs after the tab/filter change above has rendered, so the card exists.
  useEffect(() => {
    if (pendingScroll.current && scrollTo(pendingScroll.current)) pendingScroll.current = null;
  });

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
          {/* Last item of the strip. Reserved (hidden, inert, same box) until eligible, so nothing moves. */}
          {rl && (rl.forYou === 'hidden' ? (
            <span aria-hidden="true" {...({ inert: '' } as Record<string, unknown>)} style={{ visibility: 'hidden' }} className="rounded-md border border-transparent px-3 py-1 text-sm font-medium">For You</span>
          ) : tabBtn('foryou', 'For You'))}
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

      {rl && <SelfBooksPrompt />}

      {rl && tab === 'foryou' && <ForYouPanel nodeById={byId} onPin={(id) => onSelectNode?.(id)} />}

      {tab === 'shortlist' && (
        <div className="space-y-6">
          {filteredShortlist.map((g) => (
            <section key={g.reader_type}>
              <h2 className="mb-1 border-b border-border pb-1.5 text-base font-bold">{g.reader_type}</h2>
              {g.blurb && <p className="mb-2 text-sm text-text-muted">{g.blurb}</p>}
              <div className="grid items-start gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
                {g.items.map((it) => {
                  const n = byId.get(it.node_id)!;
                  const src = safeHttpsUrl(it.source_url);
                  return (
                    <article key={it.node_id} id={`book-${n.id}`} aria-label={n.name} {...cardProps(n.id)}>
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="text-sm font-bold">{n.name}</h3>
                        <span className="flex items-baseline gap-2">{recCount(n.id)}{pinButton(n, g.reader_type)}{rl && <ReadControl node={n} />}</span>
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
                      {connections(n, g.reader_type)}
                    </article>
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
          <div className="grid items-start gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
            {filteredBooks.map((b) => {
              const href = safeHttpsUrl(b.url);
              return (
                <article key={b.id} id={`book-${b.id}`} aria-label={b.name} {...cardProps(b.id)}>
                  <div className="flex justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                      {href ? (
                        <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={(e) => e.stopPropagation()} className="hover:text-accent hover:underline">{b.name}</a>
                      ) : b.name}
                    </h3>
                    <span className="flex items-baseline gap-2">{recCount(b.id)}{pinButton(b, 'books')}{rl && <ReadControl node={b} />}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-text-muted">
                    {[b.author && `by ${b.author}`, b.publisher, b.genre, STATUS_LABEL[b.indie_status]].filter(Boolean).join(' · ')}
                  </p>
                  {b.tone && <p className="text-xs">Tone: {b.tone}</p>}
                  {b.cautions && <p className="text-xs text-text-muted">Cautions: {b.cautions}</p>}
                  {b.public_note && <p className="text-xs">{b.public_note}</p>}
                  {recLinks(b.id)}
                  {connections(b, 'books')}
                </article>
              );
            })}
          </div>
          {filteredBooks.length === 0 && <p className="text-sm text-text-muted">No books match.</p>}
        </>
      )}

      {tab === 'people' && (
        <>
          <div className="grid items-start gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
            {filteredPeople.map((n) => {
              const count = edgesByNode.get(n.id)?.length ?? 0;
              return (
                <article key={n.id} id={`person-${n.id}`} aria-label={n.name} {...cardProps(n.id)}>
                  <div className="flex justify-between gap-2">
                    <h3 className="text-sm font-semibold">{n.name}</h3>
                    <span className="flex items-baseline gap-2">
                      <span className="text-xs text-text-muted">{n.type === 'reviewer' ? 'Reviewer' : 'Author'}</span>
                      {pinButton(n, 'people')}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-text-muted">{count} connection{count === 1 ? '' : 's'} · hop {n.hop}</p>
                  {rl && <SelfNodeControl node={n} />}
                  {connections(n, 'people')}
                </article>
              );
            })}
          </div>
          {filteredPeople.length === 0 && <p className="text-sm text-text-muted">No one matches.</p>}
        </>
      )}
    </div>
  );
}

const HEAD_IN: Record<RecEdge['relation'], string> = {
  'reviewed-positively': 'Reviewed by',
  recommends: 'Recommended by',
  blurbed: 'Blurbed by',
  'co-publishes': 'Written by',
};
const PASSIVE: Record<RecEdge['relation'], string> = {
  'reviewed-positively': 'reviewed positively',
  recommends: 'recommended',
  blurbed: 'blurbed',
  'co-publishes': 'written',
};
const TYPE_LABEL: Record<RecNode['type'], string> = { book: 'Book', author: 'Author', reviewer: 'Reviewer' };
const EDGE_ORDER: RecEdge['edge_type'][] = ['full-review', 'explicit-recommendation', 'blurb', 'authorship', 'passing-mention'];
const INITIAL_ROWS = 6;

/**
 * Every node connected to `node` in either direction, one row per other node (the same set the galaxy
 * highlights, authorship and passing mentions included), grouped by relation. Rows are real buttons;
 * the evidence links sit beside them, not inside.
 */
function ConnectionList({ id, node, edges, byId, onSelectNode }: { id: string; node: RecNode; edges: RecEdge[]; byId: Map<string, RecNode>; onSelectNode?: (id: string) => void }) {
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(() => {
    // One edge per neighbour: the strongest by type (a review outranks a passing mention).
    const best = new Map<string, { edge: RecEdge; incoming: boolean }>();
    for (const e of edges) {
      const incoming = e.to === node.id;
      const otherId = incoming ? e.from : e.to;
      if (otherId === node.id || !byId.has(otherId)) continue;
      const cur = best.get(otherId);
      if (!cur || EDGE_ORDER.indexOf(e.edge_type) < EDGE_ORDER.indexOf(cur.edge.edge_type)) best.set(otherId, { edge: e, incoming });
    }
    return [...best.entries()]
      .map(([otherId, v]) => ({ other: byId.get(otherId)!, ...v }))
      .sort((a, b) => {
        const ka = EDGE_ORDER.indexOf(a.edge.edge_type) * 2 + (a.incoming ? 0 : 1);
        const kb = EDGE_ORDER.indexOf(b.edge.edge_type) * 2 + (b.incoming ? 0 : 1);
        return ka - kb || a.other.name.localeCompare(b.other.name);
      });
  }, [edges, byId, node.id]);

  if (rows.length === 0) return <p id={id} className="mt-2 text-xs text-text-muted" onClick={(e) => e.stopPropagation()}>No connections.</p>;

  const shown = showAll ? rows : rows.slice(0, INITIAL_ROWS);
  const groups: { key: string; heading: string; items: typeof rows }[] = [];
  for (const r of shown) {
    const key = `${r.incoming ? 'in' : 'out'}|${r.edge.edge_type}|${r.edge.relation}`;
    let g = groups.find((x) => x.key === key);
    if (!g) {
      const base = r.incoming ? HEAD_IN[r.edge.relation] : EDGE_LABEL[r.edge.relation][0].toUpperCase() + EDGE_LABEL[r.edge.relation].slice(1);
      g = { key, heading: r.edge.edge_type === 'passing-mention' ? `${base} (passing mention)` : base, items: [] };
      groups.push(g);
    }
    g.items.push(r);
  }

  return (
    <div id={id} className="mt-3 border-t border-border pt-2" onClick={(e) => e.stopPropagation()}>
      <p className="text-xs font-semibold">Connections ({rows.length})</p>
      {groups.map((g) => (
        <div key={g.key} className="mt-1.5">
          <p className="text-[11px] uppercase tracking-wide text-text-muted">{g.heading}</p>
          <ul className="space-y-1">
            {g.items.map(({ other, edge, incoming }) => (
              <li key={other.id} className="text-xs">
                <button type="button" onClick={() => onSelectNode?.(other.id)} className="font-medium text-accent hover:underline focus:outline-none focus:ring-1 focus:ring-accent/60 rounded">
                  {other.name}
                </button>{' '}
                <span className="text-text-muted">
                  {TYPE_LABEL[other.type]} · {incoming ? `${EDGE_LABEL[edge.relation]} this` : `${PASSIVE[edge.relation]} by this`}{' '}
                </span>
                {edge.edge_type !== 'authorship' && <SourceLinks edge={edge} />}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {rows.length > INITIAL_ROWS && (
        <button type="button" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} className="mt-2 text-xs text-accent hover:underline">
          {showAll ? 'Show less' : `Show ${rows.length - INITIAL_ROWS} more`}
        </button>
      )}
    </div>
  );
}
