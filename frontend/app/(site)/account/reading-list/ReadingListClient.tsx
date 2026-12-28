'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { getRecommendationsGraph, type RecNode } from '@/lib/recommendations';
import {
  deleteItem,
  dismissSelfBooks,
  getReadingList,
  markSelfBooksRead,
  purgeReadingList,
  putItem,
  setKeepUnmatched,
  setSelfNode,
  type ListItem,
  type ReadingListResponse,
} from '@/lib/readingList/api';
import { readingListCsv } from '@/lib/readingList/exportCsv';
import { clearReadingListDevice } from '@/lib/readingList/localStore';
import { SelfBooksPromptView } from '@/components/recommendations/SelfNode';
import { ImportDrawer, PRIVACY_STATEMENT } from '@/components/recommendations/ImportDrawer';

const ROW_H = 64;
const VIRTUALISE_ABOVE = 200;
const VIEWPORT_H = 640;

type Load = 'loading' | 'ready' | 'unavailable' | 'error';

function RatingRadios({ item, onRate }: { item: ListItem; onRate: (r: number) => void }) {
  const name = item.node?.name ?? 'book';
  return (
    <div role="radiogroup" aria-label={`Rating for ${name}`} className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={item.rating === n}
          aria-label={`${n} star${n === 1 ? '' : 's'}`}
          onClick={() => onRate(n)}
          className={`h-8 w-8 rounded text-lg leading-none ${item.rating !== null && n <= item.rating ? 'text-accent' : 'text-foreground/30'} hover:text-accent`}
        >
          ★
        </button>
      ))}
    </div>
  );
}

export function ReadingListClient() {
  const { user, isLoading: authLoading } = useAuth();
  const [load, setLoad] = useState<Load>('loading');
  const [list, setList] = useState<ReadingListResponse | null>(null);
  const [nodes, setNodes] = useState<RecNode[]>([]);
  const [query, setQuery] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const [scroll, setScroll] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  const reload = useCallback(async () => {
    try {
      setList(await getReadingList());
      setLoad('ready');
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      setLoad(status === 404 ? 'unavailable' : 'error');
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user) return;
    void reload();
    getRecommendationsGraph()
      .then((g) => setNodes(g.dataset?.payload?.nodes ?? []))
      .catch(() => setNodes([]));
  }, [authLoading, user, reload]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list?.items ?? []).filter((i) => !q || `${i.node?.name ?? ''} ${i.node?.author ?? ''}`.toLowerCase().includes(q));
  }, [list, query]);
  const active = items.filter((i) => i.node?.status !== 'archived');
  const archived = items.filter((i) => i.node?.status === 'archived');

  const rate = async (item: ListItem, rating: number) => {
    if (!item.node) return;
    setError('');
    try {
      await putItem(item.node.id, { rating });
      await reload();
    } catch {
      setError('Could not save that rating. Please try again.');
    }
  };
  const remove = async (item: ListItem) => {
    setError('');
    try {
      await deleteItem(item.id);
      await reload();
    } catch {
      setError('Could not remove that book. Please try again.');
    }
  };
  const toggleKeep = async (keep: boolean) => {
    setError('');
    try {
      await setKeepUnmatched(keep);
      await reload();
    } catch {
      setError('Could not change that setting.');
    }
  };
  const unlinkSelf = async () => {
    setError('');
    try {
      await setSelfNode(null);
      await reload();
    } catch {
      setError('Could not unlink that. Please try again.');
    }
  };
  const markSelf = async (ids: string[]) => {
    await markSelfBooksRead(ids);
    await reload();
  };
  const dismissSelf = async (ids: string[]) => {
    await dismissSelfBooks(ids);
    await reload();
  };
  const exportCsv = () => {
    if (!list) return;
    const url = URL.createObjectURL(new Blob([readingListCsv(list.items)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my-reading-list.csv';
    a.click();
    URL.revokeObjectURL(url);
  };
  const doDelete = async () => {
    setError('');
    try {
      await purgeReadingList();
      clearReadingListDevice();
      setConfirmDelete(false);
      await reload();
    } catch {
      setError('Could not delete your reading list. Please try again.');
    }
  };

  if (authLoading) return <div className="container mx-auto max-w-3xl px-4 py-16"><div className="h-40 animate-pulse rounded-xl bg-surface" aria-hidden="true" /></div>;
  if (!user) {
    return (
      <div className="container mx-auto max-w-3xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold">My Reading List</h1>
        <p className="mt-3 text-foreground/70">Sign in to see your reading list.</p>
        <Link href="/auth/login?from=/account/reading-list" className="mt-4 inline-block rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white">Sign in</Link>
      </div>
    );
  }
  if (load === 'loading') return <div className="container mx-auto max-w-3xl px-4 py-16"><div className="h-40 animate-pulse rounded-xl bg-surface" aria-hidden="true" /></div>;
  if (load === 'unavailable') {
    return (
      <div className="container mx-auto max-w-3xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold">This page isn&apos;t available</h1>
      </div>
    );
  }
  if (load === 'error' || !list) {
    return (
      <div className="container mx-auto max-w-3xl px-4 py-16 text-center">
        <p role="alert">We couldn&apos;t load your reading list.</p>
        <button type="button" onClick={() => void reload()} className="mt-3 rounded-lg border border-border px-3 py-1.5 text-sm">Try again</button>
      </div>
    );
  }

  const virtual = active.length > VIRTUALISE_ABOVE;
  const first = virtual ? Math.max(0, Math.floor(scroll / ROW_H) - 5) : 0;
  const last = virtual ? Math.min(active.length, Math.ceil((scroll + VIEWPORT_H) / ROW_H) + 5) : active.length;

  const row = (item: ListItem, style?: React.CSSProperties) => (
    <li key={item.id} style={style} className="flex items-center justify-between gap-3 border-b border-border px-3 py-2" >
      <div className="min-w-0">
        <p className="truncate font-medium">{item.node?.name}</p>
        <p className="truncate text-xs text-foreground/60">
          {item.node?.author}
          {item.node?.status === 'archived' ? ` · Removed in Wave ${item.node.archived_in_wave ?? '?'}` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <RatingRadios item={item} onRate={(r) => void rate(item, r)} />
        <button type="button" onClick={() => void remove(item)} aria-label={`Remove ${item.node?.name ?? 'book'}`} className="text-xs text-red-500 hover:underline">Remove</button>
      </div>
    </li>
  );

  return (
    <div className="container mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-2xl font-bold">My Reading List</h1>
      <p className="mt-1 text-sm text-foreground/60">
        {list.counts.matched} {list.counts.matched === 1 ? 'book' : 'books'}
        {list.counts.archived > 0 ? ` · ${list.counts.archived} no longer in the graph` : ''}
      </p>
      {error && <p role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500">{error}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search your list"
          aria-label="Search your list"
          className="min-w-[12rem] flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
        />
        <button type="button" onClick={() => setImportOpen(true)} className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-white">
          {list.profile.last_import_at ? 'Re-import' : 'Import'}
        </button>
        <button type="button" onClick={exportCsv} className="rounded-lg border border-border px-3 py-2 text-sm">Export my list</button>
        <Link href={list.recommendations_path} className="rounded-lg border border-border px-3 py-2 text-sm">Open in Recommendations</Link>
      </div>

      {list.self_node && (
        <section className="mt-4" aria-label="Linked as you">
          <p className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
            <span>
              Linked as you: <strong>{list.self_node.name}</strong> ({list.self_node.kind})
              {list.self_node.status !== 'active' ? ' · no longer in the graph' : ''}
            </span>
            <button type="button" onClick={() => void unlinkSelf()} aria-label={`Unlink ${list.self_node.name} from you`} className="rounded border border-border px-2 py-0.5 text-xs font-medium hover:border-accent/50">
              Unlink
            </button>
          </p>
          {list.self_node.status === 'active' && (
            <div className="mt-3">
              <SelfBooksPromptView selfNode={list.self_node} books={list.unmarked_self_books ?? []} onMarkAll={markSelf} onDismiss={dismissSelf} />
            </div>
          )}
        </section>
      )}

      {active.length === 0 && archived.length === 0 ? (
        <p className="mt-6 rounded-xl border border-border bg-surface p-6 text-sm text-foreground/70">
          {query ? 'Nothing matches that search.' : 'Nothing here yet. Import your Goodreads export, or mark books as read on the Recommendations page.'}
        </p>
      ) : (
        <>
          <div
            ref={box}
            onScroll={virtual ? (e) => setScroll(e.currentTarget.scrollTop) : undefined}
            className="mt-6 rounded-xl border border-border bg-surface"
            style={virtual ? { maxHeight: VIEWPORT_H, overflowY: 'auto' } : undefined}
          >
            <ul style={virtual ? { height: active.length * ROW_H, position: 'relative' } : undefined}>
              {active.slice(first, last).map((item, i) =>
                row(item, virtual ? { position: 'absolute', top: (first + i) * ROW_H, height: ROW_H, left: 0, right: 0 } : undefined),
              )}
            </ul>
          </div>
          {archived.length > 0 && (
            <section className="mt-6" aria-labelledby="rl-archived">
              <h2 id="rl-archived" className="text-sm font-semibold">No longer in the graph</h2>
              <ul className="mt-2 rounded-xl border border-border bg-surface">{archived.map((i) => row(i))}</ul>
            </section>
          )}
        </>
      )}

      <section className="mt-8 rounded-xl border border-border bg-surface p-4" aria-labelledby="rl-privacy">
        <h2 id="rl-privacy" className="text-sm font-semibold">Privacy</h2>
        <p className="mt-2 text-xs text-foreground/70">{PRIVACY_STATEMENT}</p>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={list.profile.keep_unmatched} onChange={(e) => void toggleKeep(e.target.checked)} className="mt-1" />
          <span>
            Keep books I&apos;ve read that aren&apos;t in the graph on your servers, so they&apos;re waiting if the graph grows.
            {list.profile.keep_unmatched
              ? ' On: these rows (title, author, rating, date) are stored on our servers and removed after 18 months of inactivity.'
              : ' Off: they stay in this browser only.'}
          </span>
        </label>
        {!list.profile.keep_unmatched && (
          <p className="mt-2 text-xs text-foreground/60">Books we can&apos;t match are remembered in this browser only.</p>
        )}
      </section>

      <section className="mt-6">
        {!confirmDelete ? (
          <button type="button" onClick={() => setConfirmDelete(true)} className="text-sm text-red-500 hover:underline">Delete my reading list</button>
        ) : (
          <div role="alertdialog" aria-label="Confirm delete" className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm">
            <p>This permanently deletes every book and rating on your list, here and on this device.</p>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => void doDelete()} className="rounded-lg bg-red-600 px-3 py-1.5 text-white">Delete everything</button>
              <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-lg border border-border px-3 py-1.5">Cancel</button>
            </div>
          </div>
        )}
      </section>

      <ImportDrawer
        open={importOpen}
        onClose={() => setImportOpen(false)}
        userId={user.id}
        existing={list.items}
        keepUnmatched={list.profile.keep_unmatched}
        nodes={nodes}
        onDone={reload}
      />
    </div>
  );
}
