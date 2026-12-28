'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CalloutSettings, ReadingListFlag, RecPayload } from '@/lib/recommendations';
import GalaxyCanvas, { type ReadoutInfo } from './GalaxyCanvas';
import { Catalogue } from './Catalogue';
import { SupportCallouts } from './SupportCallouts';
import { SuggestionForm } from './SuggestionForm';
import { ReadingListProvider, useReadingList } from './ReadingListContext';
import { ImportDrawer } from './ImportDrawer';

type DrawerMode = 'compact' | 'tall' | 'collapsed';

const HEIGHT: Record<Exclude<DrawerMode, 'collapsed'>, number> = { compact: 118, tall: 380 };

interface Props {
  title: string;
  payload: RecPayload;
  callouts: CalloutSettings;
  turnstileSiteKey: string | null;
  wave?: number;
  /** Public `features.reading_list`. Missing or `off`: no reading-list code runs and the markup is unchanged. */
  readingList?: ReadingListFlag;
}

const hdrBtn = (active: boolean) =>
  `rounded-md border px-2.5 py-1 text-xs font-medium leading-[18px] ${active ? 'border-accent bg-accent text-white' : 'border-border bg-surface hover:border-accent/50'}`;

/**
 * Owns the shared selection state. `hoveredId` comes from catalogue cards (spins the node to the front);
 * `lockedId` is the pinned node (a card click, or a click on a node in the galaxy). Hovering a node
 * inside the canvas is handled by the canvas and never changes either.
 */
/** The import drawer, mounted inside the provider (so it only exists when the reading list is not off). */
function ImportHost({ nodes }: { nodes: RecPayload['nodes'] }) {
  const rl = useReadingList();
  if (!rl || !rl.userId || !rl.list) return null;
  return (
    <ImportDrawer
      open={rl.importOpen}
      onClose={() => rl.setImportOpen(false)}
      userId={rl.userId}
      existing={rl.list.items}
      keepUnmatched={rl.list.profile.keep_unmatched}
      nodes={nodes}
      onDone={rl.reload}
    />
  );
}

export function RecommendationsExplorer({ title, payload, callouts, turnstileSiteKey, wave, readingList = 'off' }: Props) {
  const body = <ExplorerBody title={title} payload={payload} callouts={callouts} turnstileSiteKey={turnstileSiteKey} wave={wave} />;
  if (readingList === 'off') return body;
  return (
    <ReadingListProvider flag={readingList} nodes={payload.nodes} edges={payload.edges}>
      {body}
      <ImportHost nodes={payload.nodes} />
    </ReadingListProvider>
  );
}

function ExplorerBody({ title, payload, callouts, turnstileSiteKey, wave }: Omit<Props, 'readingList'>) {
  const [drawerMode, setDrawerMode] = useState<DrawerMode>('compact');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [lockedId, setLockedId] = useState<string | null>(null);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [reveal, setReveal] = useState<{ id: string; seq: number } | null>(null);
  const [drawerPx, setDrawerPx] = useState(0);
  const drawerRef = useRef<HTMLDivElement>(null);

  const activeId = hoveredId ?? lockedId;
  const canSuggest = !!turnstileSiteKey && payload.nodes.some((n) => n.type !== 'book');

  const nodeById = useMemo(() => new Map(payload.nodes.map((n) => [n.id, n])), [payload.nodes]);
  const degree = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of payload.edges) {
      m.set(e.from, (m.get(e.from) ?? 0) + 1);
      m.set(e.to, (m.get(e.to) ?? 0) + 1);
    }
    return m;
  }, [payload.edges]);

  const readout: ReadoutInfo | null = useMemo(() => {
    const n = activeId ? nodeById.get(activeId) : undefined;
    if (!n) return null;
    return { name: n.name, author: n.type === 'book' ? n.author : undefined, connections: degree.get(n.id) ?? 0, pinned: lockedId === n.id };
  }, [activeId, nodeById, degree, lockedId]);

  // A click selects/pins and replaces any catalogue-card hover; empty space clears the pin.
  const requestReveal = useCallback((id: string) => setReveal((r) => ({ id, seq: (r?.seq ?? 0) + 1 })), []);
  const onCanvasClick = useCallback(
    (id: string | null) => {
      setHoveredId(null);
      setLockedId((prev) => (id ? (prev === id ? null : id) : null));
      if (id && id !== lockedId) requestReveal(id); // unpinning the pinned node needs no reveal
    },
    [lockedId, requestReveal],
  );
  // A connection chosen in an expanded card: pin it (never toggle), drop any stuck hover, show its card.
  const selectNode = useCallback(
    (id: string) => {
      setHoveredId(null);
      setLockedId(id);
      requestReveal(id);
    },
    [requestReveal],
  );
  const toggleLock = useCallback((id: string) => setLockedId((prev) => (prev === id ? null : id)), []);

  useEffect(() => {
    if (!suggestOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSuggestOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [suggestOpen]);

  const collapsed = drawerMode === 'collapsed';

  // Measure the sticky drawer so revealed cards can clear it (plus the site header) via scroll-margin-top.
  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    const measure = () => setDrawerPx(Math.round(el.getBoundingClientRect().height));
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  const pinnedNode = lockedId ? nodeById.get(lockedId) : undefined;

  return (
    <div style={{ ['--rec-scroll-offset' as string]: `calc(var(--header-height, 0px) + ${drawerPx + 12}px)` }}>
      {/* Sticky drawer, just under the site header. */}
      <div ref={drawerRef} className="sticky z-40 border-b border-border bg-background" style={{ top: 'var(--header-height, 0px)' }}>
        <div className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2 ${collapsed ? '' : 'border-b border-border/60'}`}>
          <div className="flex flex-wrap items-baseline gap-x-2.5">
            <h1 className="text-[15px] font-bold tracking-tight">{title}</h1>
            <span className="text-xs text-text-muted">
              {wave !== undefined && <>Wave {wave} · </>}
              {payload.nodes.length} nodes, {payload.edges.length} connections
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {lockedId && (
              <button type="button" onClick={() => setLockedId(null)} className={hdrBtn(false)}>Unpin</button>
            )}
            {!collapsed && (
              <button type="button" onClick={() => setDrawerMode(drawerMode === 'compact' ? 'tall' : 'compact')} className={hdrBtn(drawerMode === 'tall')}>
                {drawerMode === 'compact' ? 'Tall view' : 'Compact view'}
              </button>
            )}
            <button type="button" onClick={() => setDrawerMode(collapsed ? 'compact' : 'collapsed')} className={hdrBtn(collapsed)}>
              {collapsed ? 'Show 3D Web' : 'Hide 3D Web'}
            </button>
          </div>
        </div>

        <GalaxyCanvas
          nodes={payload.nodes}
          edges={payload.edges}
          seeds={payload.seeds}
          activeId={activeId}
          readout={readout}
          height={HEIGHT[collapsed ? 'compact' : drawerMode]}
          visible={!collapsed}
          pinned={!!lockedId}
          onCanvasClick={onCanvasClick}
        />

        <SupportCallouts settings={callouts} onSuggest={canSuggest ? () => setSuggestOpen(true) : undefined} />
      </div>

      <div className="sr-only" role="status" aria-live="polite">
        {pinnedNode ? `Pinned ${pinnedNode.name}, ${degree.get(pinnedNode.id) ?? 0} connections.` : ''}
      </div>

      <div className="container mx-auto max-w-6xl px-4 pb-14 pt-5">
        <Catalogue
          nodes={payload.nodes}
          edges={payload.edges}
          shortlist={payload.shortlist}
          activeId={activeId}
          onHover={setHoveredId}
          onToggleLock={toggleLock}
          pinnedId={lockedId}
          onSelectNode={selectNode}
          revealRequest={reveal}
        />
      </div>

      {suggestOpen && (
        <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/60 p-4" onClick={() => setSuggestOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Suggest an update" className="mt-16 w-full max-w-lg [&>section]:my-0" onClick={(e) => e.stopPropagation()}>
            <SuggestionForm nodes={payload.nodes} intro={callouts['recommendations.suggestion_intro']} turnstileSiteKey={turnstileSiteKey} onClose={() => setSuggestOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
