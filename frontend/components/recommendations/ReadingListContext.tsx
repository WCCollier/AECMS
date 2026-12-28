'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import type { RecEdge, RecNode } from '@/lib/recommendations';
import { deleteItem, dismissSelfBooks, getReadingList, loadMatchIndex, markSelfBooksRead, putItem, setSelfNode, toReadItems, type ListItem, type ReadingListResponse, type SelfState } from '@/lib/readingList/api';
import { computeScoring, type ReadFilter, type ScoringResult } from '@/lib/readingList/scoring';
import { offMemoryHonoured, rememberOff, type PublicFlag } from '@/lib/readingList/offMemory';
import { unmatchedStore } from '@/lib/readingList/localStore';
import { buildMatcher } from '@/lib/readingList/matcher';
import type { ImportedBook } from '@/lib/readingList/adapters/types';
import type { Matched } from '@/lib/readingList/importFlow';

/** What a control slot shows (PRD 17, 9.9.0). `pending` and `empty` keep the reserved box but render nothing. */
export type SlotState = 'pending' | 'empty' | 'teaser' | 'control';

export const FILTER_KEY = 'rec.readingFilter';

interface Ctx {
  flag: Exclude<PublicFlag, 'off'>;
  slot: SlotState;
  /** Whether the For You tab is available to this viewer (signed in with access, or the signed-out teaser in `on` mode). */
  forYou: 'hidden' | 'teaser' | 'ready';
  signInHref: string;
  registerHref: string;
  list: ReadingListResponse | null;
  byUid: Map<string, ListItem>;
  scoring: ScoringResult | null;
  filter: ReadFilter;
  filterExplicit: boolean;
  setFilter: (f: ReadFilter) => void;
  mark: (node: RecNode) => Promise<void>;
  setRating: (node: RecNode, rating: number | null) => Promise<void>;
  remove: (node: RecNode) => Promise<void>;
  reload: () => Promise<void>;
  /** "This is me": link, switch (another node id) or unlink (null). Scoring and Focus update at once. */
  linkSelf: (nodeId: string | null) => Promise<void>;
  /** Marks the offered self-node books as read (create-if-absent on the server), then refreshes the list. */
  markSelfRead: (nodeIds: string[]) => Promise<void>;
  dismissSelf: (nodeIds: string[]) => Promise<void>;
  importOpen: boolean;
  setImportOpen: (v: boolean) => void;
  /** Rows kept on this device that have fuzzy or ambiguous candidates, waiting for the member's decision. */
  review: Matched[];
  resolveReview: (row: Matched, uid: string | 'none') => Promise<void>;
  userId: string | null;
  nodes: RecNode[];
}

const ReadingListContext = createContext<Ctx | null>(null);

/** Null when the reading list is off (or outside a provider): callers render exactly today's markup. */
export const useReadingList = () => useContext(ReadingListContext);

function readFilter(): { filter: ReadFilter; explicit: boolean } {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    if (v === 'liked' || v === 'all' || v === 'unrated') return { filter: v, explicit: true };
  } catch {
    /* storage unavailable */
  }
  return { filter: 'liked', explicit: false };
}

export function ReadingListProvider({ flag, nodes, edges, children }: { flag: Exclude<PublicFlag, 'off'>; nodes: RecNode[]; edges: RecEdge[]; children: ReactNode }) {
  const { user, isLoading: authLoading } = useAuth();
  const pathname = usePathname() ?? '/';
  const userId = user?.id ?? null;
  const [list, setListState] = useState<ReadingListResponse | null>(null);
  // The latest list, updated synchronously with every change, so queued writes never act on a stale render's snapshot.
  const listRef = useRef<ReadingListResponse | null>(null);
  const setList = useCallback((next: ReadingListResponse | null) => {
    listRef.current = next;
    setListState(next);
  }, []);
  const [overlay, setOverlay] = useState<'idle' | 'loading' | 'ok' | 'hidden'>('idle');
  const [{ filter, explicit }, setFilterState] = useState<{ filter: ReadFilter; explicit: boolean }>({ filter: 'liked', explicit: false });
  const [importOpen, setImportOpen] = useState(false);
  const [review, setReview] = useState<Matched[]>([]);
  const ranFor = useRef<string | null>(null);

  useEffect(() => setFilterState(((r) => ({ filter: r.filter, explicit: r.explicit }))(readFilter())), []);

  const reload = useCallback(async () => {
    try {
      setList(await getReadingList());
      setOverlay('ok');
    } catch (err: any) {
      if (err?.response?.status === 404) {
        setOverlay('hidden');
        if (userId) rememberOff(userId, flag); // only written for an owner render; never for `on`
      } else setOverlay('hidden');
    }
  }, [flag, userId, setList]);

  // One overlay call per page view for a signed-in user, unless a remembered 404 (owner mode, under 10 min) suppresses it.
  useEffect(() => {
    if (authLoading) return;
    if (!userId) {
      setList(null);
      setOverlay('idle');
      ranFor.current = null;
      return;
    }
    if (ranFor.current === userId) return;
    ranFor.current = userId;
    if (offMemoryHonoured(userId, flag)) {
      setOverlay('hidden');
      return;
    }
    setOverlay('loading');
    void reload();
  }, [authLoading, userId, flag, reload, setList]);

  // Hygiene on every load of the page (D23): idle records and other users' records leave the device.
  useEffect(() => {
    if (!userId || overlay !== 'ok') return;
    const store = unmatchedStore();
    void store.purgeOtherUsers(userId).then(() => store.purgeIdle()).catch(() => undefined);
  }, [userId, overlay]);

  // Re-run cascade steps 1-2 on on-device unmatched rows when the match index changed; queue fuzzy candidates for review.
  useEffect(() => {
    if (!userId || overlay !== 'ok' || !list || list.profile.keep_unmatched) return;
    let cancelled = false;
    (async () => {
      const rows = await unmatchedStore().list(userId);
      if (!rows.length) return;
      const { index } = await loadMatchIndex(userId);
      const matcher = buildMatcher(index);
      const auto: { uid: string; rec: (typeof rows)[number]; method: 'identifier' | 'title_author' }[] = [];
      const queue: Matched[] = [];
      for (const rec of rows) {
        if (rec.match_state === 'dismissed') continue;
        const book: ImportedBook = { title: rec.title, author: rec.author, isbns: rec.identifiers.isbn ?? [], asin: rec.identifiers.asin?.[0], external_id: rec.identifiers.goodreads_book_id?.[0], rating: rec.rating as ImportedBook['rating'], read_at: rec.read_at, shelf: 'read' };
        const outcome = matcher.match(book);
        if (outcome.kind === 'matched') auto.push({ uid: outcome.uid, rec, method: outcome.method });
        else if (outcome.kind === 'fuzzy' || outcome.kind === 'ambiguous') queue.push({ book, outcome });
      }
      if (cancelled) return;
      setReview(queue);
      if (auto.length) {
        const { importChunked } = await import('@/lib/readingList/api');
        await importChunked(auto.map((a) => ({ match_state: 'matched', node_id: a.uid, match_method: a.method, rating: a.rec.rating || undefined, read_at: a.rec.read_at, source: a.rec.source })), false);
        await unmatchedStore().remove(userId, auto.map((a) => a.rec.source_key));
        if (!cancelled) await reload();
      }
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userId, overlay, list?.profile.keep_unmatched, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const byUid = useMemo(() => new Map((list?.items ?? []).filter((i) => i.node).map((i) => [i.node!.id, i])), [list]);

  const scoring = useMemo(
    () => (list ? computeScoring({ nodes, edges, items: toReadItems(list), filter, filterExplicit: explicit, selfNode: list.self_node ?? null }) : null),
    [list, nodes, edges, filter, explicit],
  );

  const applySelf = useCallback((s: SelfState) => {
    const l = listRef.current;
    if (l) setList({ ...l, self_node: s.self_node, unmarked_self_books: s.unmarked_self_books });
  }, [setList]);
  const linkSelf = useCallback(async (nodeId: string | null) => {
    applySelf(await setSelfNode(nodeId));
  }, [applySelf]);
  const markSelfRead = useCallback(async (nodeIds: string[]) => {
    await markSelfBooksRead(nodeIds);
    await reload(); // the new rows, the pruned prompt, My Reads, Next Reads and Focus all come from one fresh list
  }, [reload]);
  const dismissSelf = useCallback(async (nodeIds: string[]) => {
    applySelf(await dismissSelfBooks(nodeIds));
  }, [applySelf]);

  const setFilter = useCallback((f: ReadFilter) => {
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      /* ignore */
    }
    setFilterState({ filter: f, explicit: true });
  }, []);

  const uidOf = (node: RecNode) => node.uid;

  const fresh = (node: RecNode, over: Partial<ListItem> = {}): ListItem => ({
    id: `tmp-${node.uid}`, node: { id: node.uid as string, slug: node.id, name: node.name, author: node.author ?? null, status: 'active', archived_in_wave: null },
    rating: null, rating_source: null, read_at: null, source: 'manual', match_method: 'manual', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...over,
  });

  const patchItems = useCallback((fn: (items: ListItem[]) => ListItem[]) => {
    const l = listRef.current;
    if (l) setList({ ...l, items: fn(l.items) });
  }, [setList]);
  /** Put the server's version of one book into the list (or take it out when the server no longer has it). */
  const settle = useCallback((uid: string, item: ListItem | null) => {
    patchItems((items) => {
      const at = items.findIndex((i) => i.node?.id === uid);
      if (!item) return at < 0 ? items : items.filter((_, k) => k !== at);
      return at < 0 ? [item, ...items] : items.map((i, k) => (k === at ? item : i));
    });
  }, [patchItems]);

  /**
   * Per-book write queue (PRD 17, 9.9.0). Every change shows at once (optimistic), but its request waits for the book's
   * earlier requests, so a star pressed while the first "mark read" is still in flight is sent after it, "Not read" deletes
   * the real saved id (not the temporary one), and responses can never land out of order. `confirmed` is what the server is
   * known to hold. A failed write rolls the book back to it once nothing newer is waiting; newer queued writes still run.
   */
  const lanes = useRef(new Map<string, { tail: Promise<void>; pending: number; confirmed: ListItem | null }>());
  const enqueue = useCallback(
    (uid: string, optimistic: (items: ListItem[]) => ListItem[], send: (confirmed: ListItem | null) => Promise<ListItem | null>): Promise<void> => {
      let lane = lanes.current.get(uid);
      if (!lane) {
        lane = { tail: Promise.resolve(), pending: 0, confirmed: null };
        lanes.current.set(uid, lane);
      }
      const l = lane;
      if (l.pending === 0) l.confirmed = listRef.current?.items.find((i) => i.node?.id === uid) ?? null;
      l.pending++;
      patchItems(optimistic);
      const done = l.tail.then(async () => {
        try {
          const saved = await send(l.confirmed);
          l.confirmed = saved;
          l.pending--;
          if (l.pending === 0) settle(uid, saved);
          else if (saved) patchItems((items) => items.map((i) => (i.node?.id === uid ? { ...i, id: saved.id } : i))); // keep the newer optimistic fields, adopt the real id
        } catch (err) {
          l.pending--;
          if (l.pending === 0) settle(uid, l.confirmed);
          throw err;
        }
      });
      l.tail = done.catch(() => undefined);
      return done;
    },
    [patchItems, settle],
  );

  const mark = useCallback(
    async (node: RecNode) => {
      const uid = uidOf(node);
      if (!uid || listRef.current?.items.some((i) => i.node?.id === uid)) return;
      await enqueue(uid, (items) => [fresh(node), ...items], async () => (await putItem(uid, {})).item);
    },
    [enqueue], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const setRating = useCallback(
    async (node: RecNode, rating: number | null) => {
      const uid = uidOf(node);
      if (!uid) return;
      const source = rating === null ? null : ('manual' as const);
      const patch = (items: ListItem[]) =>
        items.some((i) => i.node?.id === uid) ? items.map((i) => (i.node?.id === uid ? { ...i, rating, rating_source: source } : i)) : [fresh(node, { rating, rating_source: source }), ...items];
      await enqueue(uid, patch, async () => (await putItem(uid, { rating })).item);
    },
    [enqueue], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const remove = useCallback(
    async (node: RecNode) => {
      const uid = uidOf(node);
      if (!uid || !listRef.current?.items.some((i) => i.node?.id === uid)) return;
      await enqueue(uid, (items) => items.filter((i) => i.node?.id !== uid), async (confirmed) => {
        // Nothing to delete if the server never got the book (its first save failed); otherwise delete the saved id.
        if (confirmed && !confirmed.id.startsWith('tmp-')) await deleteItem(confirmed.id);
        return null;
      });
    },
    [enqueue],
  );

  const resolveReview = useCallback(
    async (row: Matched, uid: string | 'none') => {
      if (!userId) return;
      const { importChunked } = await import('@/lib/readingList/api');
      const { unmatchedKey } = await import('@/lib/readingList/keys');
      const key = await unmatchedKey(row.book);
      if (uid === 'none') {
        const rec = (await unmatchedStore().list(userId)).find((r) => r.source_key === key);
        if (rec) await unmatchedStore().putMany(userId, [{ ...rec, match_state: 'dismissed' }]);
      } else {
        await importChunked([{ match_state: 'matched', node_id: uid, match_method: 'fuzzy_confirmed', rating: row.book.rating || undefined, read_at: row.book.read_at, source: 'goodreads' }], false);
        await unmatchedStore().remove(userId, [key]);
        await reload();
      }
      setReview((q) => q.filter((r) => r !== row));
    },
    [userId, reload],
  );

  const here = typeof window !== 'undefined' ? `${pathname}#for-you` : `${pathname}#for-you`;
  const signInHref = `/auth/login?from=${encodeURIComponent(here)}`;
  const registerHref = `/auth/register?from=${encodeURIComponent(here)}`;

  let slot: SlotState = 'pending';
  if (!authLoading) {
    if (!userId) slot = flag === 'on' ? 'teaser' : 'empty';
    else if (overlay === 'ok') slot = 'control';
    else if (overlay === 'hidden') slot = 'empty';
  }
  const forYou: Ctx['forYou'] = slot === 'control' ? 'ready' : slot === 'teaser' ? 'teaser' : 'hidden';

  const value: Ctx = {
    flag, slot, forYou, signInHref, registerHref, list, byUid, scoring, filter, filterExplicit: explicit, setFilter, mark, setRating, remove, reload, linkSelf, markSelfRead, dismissSelf,
    importOpen, setImportOpen, review, resolveReview, userId, nodes,
  };
  return <ReadingListContext.Provider value={value}>{children}</ReadingListContext.Provider>;
}
