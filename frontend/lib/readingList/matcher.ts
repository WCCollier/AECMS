import type { ImportedBook } from './adapters/types';
import { authorKey, normTitle } from './normalize';

/** Body of GET /recommendations/match-index (active books only; PRD 17, 8.8). */
export interface MatchIndexBook {
  uid: string;
  slug: string;
  tk: string;
  ak: string;
  isbn: string[];
  asin: string[];
  gr: string[];
  alias: string[];
}
export interface MatchIndex {
  etag: string;
  wave: number;
  books: MatchIndexBook[];
}

export type MatchMethod = 'identifier' | 'title_author';

export interface Candidate {
  uid: string;
  slug: string;
  tk: string;
  score: number;
}

export type MatchOutcome =
  | { kind: 'matched'; uid: string; method: MatchMethod }
  | { kind: 'ambiguous'; candidates: Candidate[] }
  | { kind: 'fuzzy'; candidates: Candidate[] }
  | { kind: 'unmatched' };

export const FUZZY_THRESHOLD = 0.8;

const tokenSet = (tk: string) => new Set(tk.split(' ').filter(Boolean));

/** Token-set similarity (Jaccard). */
export function tokenSimilarity(a: string, b: string): number {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

/** The title before a colon or dash subtitle separator, normalized. */
export function titlePrefixKey(title: string): string {
  return normTitle(String(title ?? '').split(/\s*[:\u2013\u2014]\s*|\s+-\s+/)[0]);
}

const splitAuthors = (primary: string, extra?: string) =>
  [primary, ...(extra ? extra.split(/[;,]/) : [])].map((a) => authorKey(a)).filter((k, i, all) => !!k && all.indexOf(k) === i);

/** Lookup structures built once per match index. */
export interface Matcher {
  index: MatchIndex;
  match(book: ImportedBook): MatchOutcome;
}

export function buildMatcher(index: MatchIndex): Matcher {
  const byIdent = new Map<string, Set<string>>();
  const byTitleAuthor = new Map<string, Set<string>>();
  const byAuthor = new Map<string, MatchIndexBook[]>();
  const add = <K>(m: Map<K, Set<string>>, k: K, uid: string) => m.set(k, (m.get(k) ?? new Set<string>()).add(uid));

  for (const b of index.books) {
    for (const v of b.isbn) add(byIdent, `isbn|${v}`, b.uid);
    for (const v of b.asin) add(byIdent, `asin|${v}`, b.uid);
    for (const v of b.gr) add(byIdent, `gr|${v}`, b.uid);
    add(byTitleAuthor, `${b.tk}|${b.ak}`, b.uid);
    for (const al of b.alias) add(byTitleAuthor, `${al}|${b.ak}`, b.uid);
    if (b.ak) byAuthor.set(b.ak, [...(byAuthor.get(b.ak) ?? []), b]);
  }
  const bySlug = new Map(index.books.map((b) => [b.uid, b]));
  const cand = (uid: string, score: number): Candidate => ({ uid, slug: bySlug.get(uid)!.slug, tk: bySlug.get(uid)!.tk, score });

  return {
    index,
    match(book) {
      // 1. exact identifier
      const hits = new Set<string>();
      for (const v of book.isbns) for (const u of byIdent.get(`isbn|${v}`) ?? []) hits.add(u);
      if (book.asin) for (const u of byIdent.get(`asin|${book.asin.toUpperCase()}`) ?? []) hits.add(u);
      if (book.external_id) for (const u of byIdent.get(`gr|${book.external_id}`) ?? []) hits.add(u);
      if (hits.size === 1) return { kind: 'matched', uid: [...hits][0], method: 'identifier' };
      if (hits.size > 1) return { kind: 'ambiguous', candidates: [...hits].map((u) => cand(u, 1)) };

      // 2. normalized (title, author), the primary author first, then secondary authors
      const tk = normTitle(book.title);
      const aks = splitAuthors(book.author, book.additional_authors);
      const exact = new Set<string>();
      for (const ak of aks) for (const u of byTitleAuthor.get(`${tk}|${ak}`) ?? []) exact.add(u);
      if (exact.size === 1) return { kind: 'matched', uid: [...exact][0], method: 'title_author' };
      if (exact.size > 1) return { kind: 'ambiguous', candidates: [...exact].map((u) => cand(u, 1)) };

      // 3. fuzzy, for review only: a shared author key, and similar title or a shared pre-subtitle part
      const prefix = titlePrefixKey(book.title);
      const found = new Map<string, number>();
      for (const ak of aks) {
        for (const b of byAuthor.get(ak) ?? []) {
          let score = Math.max(tokenSimilarity(tk, b.tk), ...b.alias.map((a) => tokenSimilarity(tk, a)));
          const bt = b.tk.split(' ');
          const it = tk.split(' ');
          const subtitleMatch =
            (prefix && prefix !== tk && prefix === b.tk) || (bt.length >= 2 && bt.length < it.length && it.slice(0, bt.length).join(' ') === b.tk) || (it.length >= 2 && it.length < bt.length && bt.slice(0, it.length).join(' ') === tk);
          if (subtitleMatch) score = Math.max(score, FUZZY_THRESHOLD);
          if (score >= FUZZY_THRESHOLD) found.set(b.uid, Math.max(found.get(b.uid) ?? 0, score));
        }
      }
      if (found.size) {
        const candidates = [...found].map(([u, s]) => cand(u, Math.round(s * 100) / 100)).sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug)).slice(0, 3);
        return { kind: 'fuzzy', candidates };
      }
      return { kind: 'unmatched' };
    },
  };
}
