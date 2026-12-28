import type { RecEdge } from '../recommendations';
import { SCORING, type ScoringResult } from './scoring';

/**
 * Graph Focus sets (PRD 17, 10.1). Pure: turns the scoring output into the per-pill emphasized sets, the pill counts,
 * the announcement text and the persisted preferences. The canvas and the explorer only consume these.
 */
export type FocusRole = 'read' | 'match' | 'next';
export type FocusPill = 'all' | 'matches' | 'next' | 'reads';

export const FOCUS_KEY = 'rec.focus';
export const FOCUS_PILL_KEY = 'rec.focusPill';

export const FOCUS_PILLS: { id: FocusPill; label: string; short: string }[] = [
  { id: 'all', label: 'All', short: 'All' },
  { id: 'matches', label: 'Taste Matches', short: 'Matches' },
  { id: 'next', label: 'Next Reads', short: 'Next' },
  { id: 'reads', label: 'My Reads', short: 'Mine' },
];

export interface FocusModel {
  /** Capped (12 / 20 / 40) primary-role ids, in ranking order. */
  matches: string[];
  next: string[];
  reads: string[];
  /** Matches that are one of the top-2 vouchers of a Next Read (they may sit outside the capped match list). */
  topVouchers: string[];
  /** Match id to the read books it recommended (non-authorship edges). */
  vouched: Map<string, Set<string>>;
  /** Primary-role counts per pill; `all` is the size of the distinct union. */
  counts: Record<FocusPill, number>;
}

/** A person recommending a book: an endorsement edge, not authorship or co-publishing. */
export const isVouchingEdge = (e: Pick<RecEdge, 'edge_type' | 'relation'>) => e.edge_type !== 'authorship' && e.relation !== 'co-publishes';

export function buildFocusModel(scoring: Pick<ScoringResult, 'matches' | 'nextReads' | 'myReads'>, edges: RecEdge[]): FocusModel {
  const matches = scoring.matches.slice(0, SCORING.CAPS.matches).map((m) => m.id);
  const next = scoring.nextReads.slice(0, SCORING.CAPS.nextReads).map((n) => n.id);
  const reads = scoring.myReads.slice(0, SCORING.CAPS.myReads).map((r) => r.id);

  const nextSet = new Set(next);
  const vouchers = new Set<string>();
  for (const n of scoring.nextReads) {
    if (!nextSet.has(n.id)) continue;
    for (const v of n.provenance.vouchers.slice(0, 2)) vouchers.add(v.id);
  }

  const matchSet = new Set(matches);
  const readSet = new Set(reads);
  const vouched = new Map<string, Set<string>>();
  for (const e of edges) {
    if (!matchSet.has(e.from) || !readSet.has(e.to) || !isVouchingEdge(e)) continue;
    const s = vouched.get(e.from) ?? new Set<string>();
    s.add(e.to);
    vouched.set(e.from, s);
  }

  return {
    matches,
    next,
    reads,
    topVouchers: [...vouchers],
    vouched,
    counts: { all: new Set([...matches, ...next, ...reads]).size, matches: matches.length, next: next.length, reads: reads.length },
  };
}

/** Focus needs at least one active, in-graph, matched book. */
export const focusEligible = (m: FocusModel | null) => !!m && m.reads.length > 0;

/** Every personalized node with its role (the Ambient markers). Roles are disjoint. */
export function allRoles(m: FocusModel): Map<string, FocusRole> {
  const out = new Map<string, FocusRole>();
  for (const id of m.reads) out.set(id, 'read');
  for (const id of m.next) out.set(id, 'next');
  for (const id of m.matches) out.set(id, 'match');
  return out;
}

/** The emphasized set of a pill (D20): fully lit, pickable, and the only nodes whose vouching edges are drawn. */
export function emphasizedRoles(m: FocusModel, pill: FocusPill): Map<string, FocusRole> {
  const out = new Map<string, FocusRole>();
  if (pill === 'all') return allRoles(m);
  if (pill === 'reads') {
    for (const id of m.reads) out.set(id, 'read');
  } else if (pill === 'matches') {
    const read = new Set<string>();
    for (const id of m.matches) {
      out.set(id, 'match');
      for (const b of m.vouched.get(id) ?? []) read.add(b);
    }
    for (const id of read) out.set(id, 'read');
  } else {
    for (const id of m.next) out.set(id, 'next');
    for (const id of m.topVouchers) out.set(id, 'match');
  }
  return out;
}

/** Whether a pin survives a switch to this pill (D20 / 10.3: a pin outside the new set clears). */
export const pinSurvives = (m: FocusModel, pill: FocusPill, pinned: string | null) => !pinned || emphasizedRoles(m, pill).has(pinned);

/** A stored pill only applies while it has something in it; otherwise All (never persisted as a side effect). */
export function effectivePill(stored: FocusPill | null, counts: Record<FocusPill, number>): FocusPill {
  return stored && counts[stored] > 0 ? stored : 'all';
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The aria-live text on toggle and on pill change. */
export function focusAnnouncement(m: FocusModel, pill: FocusPill): string {
  const matches = plural(m.counts.matches, 'taste match', 'taste matches');
  const next = plural(m.counts.next, 'next read', 'next reads');
  const reads = plural(m.counts.reads, 'book you have read', 'books you have read');
  if (pill === 'matches') return `Focus on: ${matches}`;
  if (pill === 'next') return `Focus on: ${next}`;
  if (pill === 'reads') return `Focus on: ${reads}`;
  if (m.counts.matches === 0 && m.counts.next === 0) return `Focus on: ${reads}`;
  return `Focus on: ${matches}, ${next}`;
}

// ---- Persistence (localStorage; every access guarded) ----

export function readFocusPref(): boolean {
  try {
    return localStorage.getItem(FOCUS_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeFocusPref(on: boolean): void {
  try {
    if (on) localStorage.setItem(FOCUS_KEY, '1');
    else localStorage.removeItem(FOCUS_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function readPillPref(): FocusPill | null {
  try {
    const v = localStorage.getItem(FOCUS_PILL_KEY);
    return v === 'all' || v === 'matches' || v === 'next' || v === 'reads' ? v : null;
  } catch {
    return null;
  }
}

export function writePillPref(p: FocusPill): void {
  try {
    localStorage.setItem(FOCUS_PILL_KEY, p);
  } catch {
    /* storage unavailable */
  }
}
