import type { ImportedBook } from './adapters/types';
import type { ImportItem, ListItem } from './api';
import { unmatchedKey } from './keys';
import type { Candidate, MatchOutcome, Matcher } from './matcher';
import type { UnmatchedRecord } from './localStore';

/** A parsed row with its match outcome and the member's decision on it. */
export interface Matched {
  book: ImportedBook;
  outcome: MatchOutcome;
  /** For fuzzy or ambiguous rows: the candidate the member confirmed, 'none' for "Not this", undefined while undecided / skipped. */
  decision?: { uid: string } | 'none';
}

export interface MatchSummary {
  matched: number;
  needsReview: number;
  notInGraph: number;
}

/** Matches every book in idle-time slices so a 10,000-row file never blocks the page. */
export async function matchAll(books: ImportedBook[], matcher: Matcher, onProgress?: (done: number, total: number) => void, slice = 250): Promise<Matched[]> {
  const out: Matched[] = [];
  const idle = (fn: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => fn()) : setTimeout(fn, 0));
  for (let i = 0; i < books.length; i += slice) {
    await new Promise<void>((resolve) =>
      idle(() => {
        for (const book of books.slice(i, i + slice)) out.push({ book, outcome: matcher.match(book) });
        onProgress?.(Math.min(i + slice, books.length), books.length);
        resolve();
      }),
    );
  }
  return out;
}

export function summarize(rows: Matched[]): MatchSummary {
  let matched = 0;
  let needsReview = 0;
  let notInGraph = 0;
  for (const r of rows) {
    if (r.outcome.kind === 'matched') matched++;
    else if (r.outcome.kind === 'fuzzy' || r.outcome.kind === 'ambiguous') {
      if (r.decision === 'none') notInGraph++;
      else if (r.decision) matched++;
      else needsReview++;
    } else notInGraph++;
  }
  return { matched, needsReview, notInGraph };
}

/** The resolved node (if any) of a row: an automatic match, or the member's confirmed candidate. */
function resolvedUid(r: Matched): { uid: string; method: 'identifier' | 'title_author' | 'fuzzy_confirmed' } | null {
  if (r.outcome.kind === 'matched') return { uid: r.outcome.uid, method: r.outcome.method };
  if ((r.outcome.kind === 'fuzzy' || r.outcome.kind === 'ambiguous') && r.decision && r.decision !== 'none') return { uid: r.decision.uid, method: 'fuzzy_confirmed' };
  return null;
}

/** Re-reads collapse to one row: the later read_at wins (and takes its rating). */
export function collapseRereads<T extends { key: string; rating: number; read_at?: string }>(rows: T[]): T[] {
  const best = new Map<string, T>();
  for (const r of rows) {
    const cur = best.get(r.key);
    if (!cur || (r.read_at ?? '') > (cur.read_at ?? '') || ((r.read_at ?? '') === (cur.read_at ?? '') && r.rating > cur.rating)) best.set(r.key, r);
  }
  return [...best.values()];
}

export interface PreparedImport {
  /** Matched rows only: the default upload. */
  matched: ImportItem[];
  /** Rows that stay on this device unless the member opted in to server retention. */
  unmatched: { record: Omit<UnmatchedRecord, 'key' | 'user_id' | 'updated_at'>; item: ImportItem }[];
}

const idents = (b: ImportedBook): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  if (b.isbns.length) out.isbn = b.isbns.slice(0, 2);
  if (b.asin) out.asin = [b.asin];
  if (b.external_id) out.goodreads_book_id = [b.external_id];
  return out;
};

/** Splits parsed rows into the matched upload and the unmatched/dismissed rows (never uploaded by default). */
export async function prepareImport(rows: Matched[], opts: { source: 'goodreads' | 'storygraph'; replacesKeys?: Map<Matched, string> }): Promise<PreparedImport> {
  const matched: (ImportItem & { key: string })[] = [];
  const unmatched: PreparedImport['unmatched'] = [];
  const seenUnmatched = new Set<string>();
  for (const r of rows) {
    const res = resolvedUid(r);
    const base = { rating: r.book.rating || undefined, read_at: r.book.read_at, source: opts.source } as const;
    if (res) {
      const item: ImportItem & { key: string } = { key: res.uid, match_state: 'matched', node_id: res.uid, match_method: res.method, ...base };
      const replaces = opts.replacesKeys?.get(r);
      if (replaces && res.method === 'fuzzy_confirmed') item.replaces_source_key = replaces;
      matched.push(item);
      continue;
    }
    const key = await unmatchedKey(r.book);
    if (seenUnmatched.has(key)) continue;
    seenUnmatched.add(key);
    const state = r.decision === 'none' ? 'dismissed' : 'unmatched';
    const identifiers = idents(r.book);
    const record = {
      source_key: key, title: r.book.title, author: r.book.author, identifiers, rating: r.book.rating, read_at: r.book.read_at,
      source: opts.source, match_state: state,
    } as const;
    unmatched.push({
      record,
      item: { source_key: key, match_state: state, title: r.book.title, author: r.book.author, identifiers, rating: r.book.rating || undefined, read_at: r.book.read_at, source: opts.source },
    });
  }
  const collapsed = collapseRereads(matched.map((m) => ({ ...m, rating: m.rating ?? 0 })));
  return { matched: collapsed.map(({ key: _key, rating, ...rest }) => ({ ...rest, rating: rating || undefined }) as ImportItem), unmatched };
}

/** How many of the member's hand-set ratings the file would change if "Replace my edited ratings" were ticked. */
export function countEditedRatingChanges(existing: ListItem[], matchedItems: ImportItem[]): number {
  const manual = new Map(existing.filter((i) => i.node && i.rating_source === 'manual' && i.rating !== null).map((i) => [i.node!.id, i.rating as number]));
  let n = 0;
  for (const it of matchedItems) if (it.node_id && it.rating && manual.has(it.node_id) && manual.get(it.node_id) !== it.rating) n++;
  return n;
}

/** Candidate display line for the review drawer. */
export const candidateLabel = (c: Candidate, names: Map<string, string>) => names.get(c.uid) ?? c.slug;
