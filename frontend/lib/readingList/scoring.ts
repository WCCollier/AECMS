import type { EdgeType, RecEdge, RecNode } from '../recommendations';

/**
 * Client-side, pure, deterministic scoring (PRD 17, 9.8). Everything tunable is in SCORING, so a weight flip is one line.
 * Taste Matches are people (reviewers or authors) whose recommendations overlap the books the member rates;
 * Next Reads are unread books those people recommend. Every result carries human-readable provenance.
 */
export const SCORING = {
  EDGE_STRENGTH: { 'full-review': 1.0, 'explicit-recommendation': 1.0, blurb: 0.6, 'passing-mention': 0.4 } as Record<string, number>,
  /** D4 default: the negative low-star set. */
  RATING_WEIGHT: { 5: 1.0, 4: 0.75, 3: 0.15, 2: -0.25, 1: -0.5, unrated: 0.4 } as Record<string, number>,
  /** D4 alternative: 2 and 1 stars count for nothing (3 stars stays 0.15). Tests run over both sets. */
  RATING_WEIGHT_NEUTRAL: { 5: 1.0, 4: 0.75, 3: 0.15, 2: 0, 1: 0, unrated: 0.4 } as Record<string, number>,
  MIN_MATCH_SCORE: 0.3,
  CAPS: { matches: 12, nextReads: 20, myReads: 40 },
  /** "Show more" in the For You list only; Focus markers stay at CAPS.matches. */
  MATCHES_EXPANDED: 30,
} as const;

export type WeightSet = 'negative' | 'neutral';
export type ReadFilter = 'liked' | 'all' | 'unrated';
export type EffectiveFilter = ReadFilter | 'liked_plus_unrated';

/** One of the member's items as returned by GET /recommendations/me/reading-list. */
export interface ReadItem {
  /** The node uid (server id). */
  uid: string;
  /** Node slug, the fallback join key when the payload has no uid. */
  slug?: string;
  rating: number | null;
  read_at?: string | null;
  /** archived nodes stay in the list but out of scoring. */
  archived?: boolean;
}

export interface ScoringInput {
  nodes: RecNode[];
  edges: RecEdge[];
  items: ReadItem[];
  filter: ReadFilter;
  /** True when the member picked the filter explicitly (no auto-fallback then). */
  filterExplicit?: boolean;
  weights?: WeightSet;
  /**
   * The member's own node ("This is me"): `id` is the server uid, `slug` the payload id. They never appear as their own
   * Taste Match or as a voucher, their endorsements feed no Next Reads, and books they wrote are not suggested to them.
   */
  selfNode?: { id: string; slug?: string } | null;
}

export interface NamedRef {
  id: string;
  name: string;
}

export interface TasteMatch extends NamedRef {
  score: number;
  /** The member's books this person recommended, strongest first (the evidence). */
  supporting: (NamedRef & { weight: number })[];
}

export interface Provenance {
  vouchers: (NamedRef & { v: number; edge: RecEdge })[];
  favorites: NamedRef[];
  /** Plain text for the voucher/favorite sentence, e.g. "Recommended by X & Y, who also recommended your favorites A & B." */
  text: string;
}

export interface NextRead extends NamedRef {
  score: number;
  provenance: Provenance;
}

export interface MyRead extends NamedRef {
  weight: number;
  rating: number | null;
}

export interface ScoringResult {
  state: 'ok' | 'needs_more';
  effective_filter: EffectiveFilter;
  /** True when the default filter fell back to "liked + unrated" (D19). */
  fallback: boolean;
  /** The member's in-graph, active books (any rating). */
  inGraphCount: number;
  workingCount: number;
  /** Every match above the threshold, ranked, uncapped. */
  matchesAll: TasteMatch[];
  /** Capped at CAPS.matches (also what Focus uses). */
  matches: TasteMatch[];
  /** Capped at MATCHES_EXPANDED, for "Show more". */
  matchesMore: TasteMatch[];
  nextReads: NextRead[];
  myReads: MyRead[];
}

const PEOPLE = new Set(['reviewer', 'author']);
const isEndorsement = (e: Pick<RecEdge, 'edge_type' | 'relation'>) => e.edge_type !== 'authorship' && e.relation !== 'co-publishes';
const isAuthorship = (e: Pick<RecEdge, 'edge_type' | 'relation'>) => e.edge_type === 'authorship' || e.relation === 'co-publishes';
const strength = (t: EdgeType | string) => SCORING.EDGE_STRENGTH[t] ?? 0;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function ratingWeight(rating: number | null, set: WeightSet = 'negative'): number {
  const table = set === 'neutral' ? SCORING.RATING_WEIGHT_NEUTRAL : SCORING.RATING_WEIGHT;
  return rating && rating >= 1 && rating <= 5 ? table[String(rating)] : table.unrated;
}

const rarity = (indeg: number) => Math.pow(Math.max(1, indeg), -0.5);
const conf = (m: number) => m / (m + 1);
const damp = (out: number) => 1 / (1 + 0.25 * Math.log(Math.max(1, out / 10)));

function joinText(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names[0]} & ${names[1]}`;
}

export function provenanceText(vouchers: string[], favorites: string[]): string {
  const by = `Recommended by ${joinText(vouchers.slice(0, 2))}`;
  return favorites.length ? `${by}, who also recommended your ${favorites.length > 1 ? 'favorites' : 'favorite'} ${joinText(favorites.slice(0, 2))}.` : `${by}.`;
}

export function computeScoring(input: ScoringInput): ScoringResult {
  const weights = input.weights ?? 'negative';
  const byId = new Map(input.nodes.map((n) => [n.id, n]));
  const byUid = new Map(input.nodes.filter((n) => n.uid).map((n) => [n.uid as string, n]));

  // Join the member's items to payload books: by uid, then by slug. Unknown items are ignored until the payload catches up.
  const resolved = new Map<string, { node: RecNode; item: ReadItem }>();
  for (const item of input.items) {
    const node = byUid.get(item.uid) ?? (item.slug ? byId.get(item.slug) : undefined);
    if (!node || node.type !== 'book') continue;
    const prev = resolved.get(node.id);
    if (!prev || (item.read_at ?? '') > (prev.item.read_at ?? '')) resolved.set(node.id, { node, item });
  }
  // Every book the member listed (any rating, including archived ones the payload still carries) is "already read".
  const alreadyRead = new Set(resolved.keys());
  const active = [...resolved.values()].filter((r) => !r.item.archived);

  const liked = active.filter((r) => (r.item.rating ?? 0) >= 4);
  const unrated = active.filter((r) => r.item.rating === null);
  let effective: EffectiveFilter = input.filter;
  let fallback = false;
  let working: typeof active;
  if (input.filter === 'all') working = active;
  else if (input.filter === 'unrated') working = unrated;
  else if (!input.filterExplicit && liked.length < 2 && liked.length + unrated.length >= 2) {
    working = [...liked, ...unrated];
    effective = 'liked_plus_unrated';
    fallback = true;
  } else working = liked;

  const empty = (): ScoringResult => ({
    state: 'needs_more', effective_filter: effective, fallback, inGraphCount: active.length, workingCount: working.length,
    matchesAll: [], matches: [], matchesMore: [], nextReads: [], myReads: myReadsOf(),
  });
  function myReadsOf(): MyRead[] {
    return active
      .map((r) => ({ id: r.node.id, name: r.node.name, weight: ratingWeight(r.item.rating, weights), rating: r.item.rating, read_at: r.item.read_at ?? '' }))
      .sort((a, b) => b.weight - a.weight || b.read_at.localeCompare(a.read_at) || a.name.localeCompare(b.name))
      .slice(0, SCORING.CAPS.myReads)
      .map(({ id, name, weight, rating }) => ({ id, name, weight, rating }));
  }
  if (active.length < 2) return empty();

  // The self node's payload id: joined by uid first, then by slug (the payload may carry either, like the items).
  const selfKey = input.selfNode ? (byUid.get(input.selfNode.id) ?? (input.selfNode.slug ? byId.get(input.selfNode.slug) : undefined))?.id ?? null : null;
  const selfAuthored = new Set<string>(); // books the member wrote: never offered back to them

  // Edge tables from people to books. Strength per (person, book) is the strongest edge between them.
  const recs = new Map<string, Map<string, { strength: number; edge: RecEdge }>>(); // person -> book -> best endorsement
  const authored = new Set<string>(); // `${person}|${book}`
  const recommenders = new Map<string, Set<string>>(); // book -> distinct non-authorship recommenders
  for (const e of input.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!from || !to || !PEOPLE.has(from.type) || to.type !== 'book') continue;
    if (selfKey && e.from === selfKey) {
      // The member is out of the pool entirely (matches, vouchers, rarity); only what they wrote is remembered.
      if (isAuthorship(e)) selfAuthored.add(e.to);
      continue;
    }
    if (isAuthorship(e)) {
      authored.add(`${e.from}|${e.to}`);
      continue;
    }
    if (!isEndorsement(e)) continue;
    const row = recs.get(e.from) ?? new Map();
    const cur = row.get(e.to);
    if (!cur || strength(e.edge_type) > cur.strength) row.set(e.to, { strength: strength(e.edge_type), edge: e });
    recs.set(e.from, row);
    recommenders.set(e.to, (recommenders.get(e.to) ?? new Set()).add(e.from));
  }
  // Self-promotion: a person's recommendation of their own book does not count.
  for (const [person, row] of recs) for (const book of [...row.keys()]) if (authored.has(`${person}|${book}`)) row.delete(book);

  const indeg = (b: string) => recommenders.get(b)?.size ?? 0;
  const workingById = new Map(working.map((r) => [r.node.id, { w: ratingWeight(r.item.rating, weights), node: r.node }]));

  // Taste Matches
  const all: TasteMatch[] = [];
  for (const [personId, row] of recs) {
    let sum = 0;
    let m = 0;
    const supporting: TasteMatch['supporting'] = [];
    for (const [bookId, { strength: s }] of row) {
      const w = workingById.get(bookId);
      if (!w) continue;
      sum += w.w * s * rarity(indeg(bookId));
      if (w.w > 0) m++;
      supporting.push({ id: bookId, name: w.node.name, weight: w.w });
    }
    if (m === 0) continue;
    const score = conf(m) * damp(row.size) * sum;
    if (score < SCORING.MIN_MATCH_SCORE) continue;
    supporting.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
    all.push({ id: personId, name: byId.get(personId)!.name, score, supporting });
  }
  // Internal scores stay unrounded (they feed s_p); outputs are rounded to 3 decimals at the end.
  all.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  // Next Reads
  const matchScore = new Map(all.map((m) => [m.id, m.score]));
  const candidates = new Map<string, { person: string; v: number; edge: RecEdge }[]>();
  for (const m of all) {
    const row = recs.get(m.id)!;
    for (const [bookId, { strength: s, edge }] of row) {
      if (alreadyRead.has(bookId) || selfAuthored.has(bookId)) continue;
      const list = candidates.get(bookId) ?? [];
      list.push({ person: m.id, v: s_p(matchScore.get(m.id)!) * s, edge });
      candidates.set(bookId, list);
    }
  }
  const nextReads: NextRead[] = [];
  for (const [bookId, list] of candidates) {
    list.sort((a, b) => b.v - a.v || byId.get(a.person)!.name.localeCompare(byId.get(b.person)!.name));
    const score = list.reduce((acc, x, i) => acc + x.v * Math.pow(0.5, i), 0);
    const top = list.slice(0, 2);
    // favorites: the member's highest-weighted working books the vouchers recommended (shared by both when two)
    const sets = top.map((t) => new Set(recs.get(t.person)!.keys()));
    let shared = [...workingById.keys()].filter((id) => sets.every((s) => s.has(id)));
    if (shared.length === 0) shared = [...workingById.keys()].filter((id) => sets.some((s) => s.has(id)));
    const favorites = shared
      .map((id) => ({ id, name: workingById.get(id)!.node.name, w: workingById.get(id)!.w }))
      .sort((a, b) => b.w - a.w || a.name.localeCompare(b.name))
      .slice(0, 2)
      .map(({ id, name }) => ({ id, name }));
    const vouchers = top.map((t) => ({ id: t.person, name: byId.get(t.person)!.name, v: round3(t.v), edge: t.edge }));
    nextReads.push({
      id: bookId, name: byId.get(bookId)!.name, score: round3(score),
      provenance: { vouchers, favorites, text: provenanceText(vouchers.map((v) => v.name), favorites.map((f) => f.name)) },
    });
  }
  nextReads.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const out = all.map((m) => ({ ...m, score: round3(m.score) }));
  return {
    state: 'ok', effective_filter: effective, fallback, inGraphCount: active.length, workingCount: working.length,
    matchesAll: out, matches: out.slice(0, SCORING.CAPS.matches), matchesMore: out.slice(0, SCORING.MATCHES_EXPANDED),
    nextReads: nextReads.slice(0, SCORING.CAPS.nextReads), myReads: myReadsOf(),
  };
}

/** s_p = TM / (TM + 1) */
function s_p(tm: number): number {
  return tm / (tm + 1);
}
