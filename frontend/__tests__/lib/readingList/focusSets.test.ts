import { computeScoring } from '@/lib/readingList/scoring';
import type { RecEdge, RecNode } from '@/lib/recommendations';
import {
  FOCUS_KEY,
  FOCUS_PILL_KEY,
  allRoles,
  buildFocusModel,
  effectivePill,
  emphasizedRoles,
  focusAnnouncement,
  focusEligible,
  isVouchingEdge,
  pinSurvives,
  readFocusPref,
  readPillPref,
  writeFocusPref,
  writePillPref,
  type FocusModel,
} from '@/lib/readingList/focusSets';

// PRD 9.8 worked example 1: matches R1, R2; next reads b3, b7, b5, b4; the member read b1 (5) and b2 (4).
const person = (id: string, type: 'reviewer' | 'author' = 'reviewer'): RecNode => ({ id, type, name: id.toUpperCase(), indie_status: 'indie', hop: 1 });
const book = (id: string): RecNode => ({ id, type: 'book', uid: `uid-${id}`, name: id, indie_status: 'indie', hop: 2 });
const nodes: RecNode[] = [person('r1'), person('r2'), person('a3', 'author'), ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'].map(book)];
let n = 0;
const rec = (from: string, to: string, edge_type: RecEdge['edge_type']): RecEdge => ({ id: `e${++n}`, from, to, relation: 'reviewed-positively', edge_type, source_url: 'https://x.test', date_found: 'd' });
const edges: RecEdge[] = [
  rec('r1', 'b1', 'full-review'), rec('r1', 'b2', 'blurb'), rec('r1', 'b3', 'explicit-recommendation'), rec('r1', 'b4', 'passing-mention'), rec('r1', 'b7', 'blurb'),
  rec('r2', 'b1', 'explicit-recommendation'), rec('r2', 'b5', 'full-review'), rec('r2', 'b7', 'explicit-recommendation'),
  rec('a3', 'b2', 'explicit-recommendation'), rec('a3', 'b6', 'explicit-recommendation'),
  rec('a3', 'b6', 'authorship'),
];
const scoring = computeScoring({ nodes, edges, filter: 'liked', items: [{ uid: 'uid-b1', rating: 5 }, { uid: 'uid-b2', rating: 4 }] });
const model = buildFocusModel(scoring, edges);

describe('focus model', () => {
  it('takes primary roles from the scoring output', () => {
    expect(model.matches).toEqual(['r1', 'r2']);
    expect(model.next).toEqual(['b3', 'b7', 'b5', 'b4']);
    expect([...model.reads].sort()).toEqual(['b1', 'b2']);
    expect(model.counts).toEqual({ all: 8, matches: 2, next: 4, reads: 2 });
  });

  it('is eligible only with at least one in-graph read book', () => {
    expect(focusEligible(model)).toBe(true);
    expect(focusEligible(null)).toBe(false);
    const none = buildFocusModel(computeScoring({ nodes, edges, filter: 'liked', items: [] }), edges);
    expect(focusEligible(none)).toBe(false);
    // archived items are excluded from My Reads
    const archived = buildFocusModel(computeScoring({ nodes, edges, filter: 'liked', items: [{ uid: 'uid-b1', rating: 5, archived: true }] }), edges);
    expect(focusEligible(archived)).toBe(false);
    // one read, no matches: still eligible
    const one = buildFocusModel(computeScoring({ nodes, edges, filter: 'liked', items: [{ uid: 'uid-b1', rating: 5 }] }), edges);
    expect(focusEligible(one)).toBe(true);
    expect(one.counts).toEqual({ all: 1, matches: 0, next: 0, reads: 1 });
  });

  it('keeps the three roles disjoint', () => {
    const roles = allRoles(model);
    expect(roles.size).toBe(model.counts.all);
    expect(roles.get('r1')).toBe('match');
    expect(roles.get('b3')).toBe('next');
    expect(roles.get('b1')).toBe('read');
  });
});

describe('emphasized set per pill (D20)', () => {
  const ids = (p: Parameters<typeof emphasizedRoles>[1]) => [...emphasizedRoles(model, p).keys()].sort();

  it('All = matches + next + read', () => expect(ids('all')).toEqual(['b1', 'b2', 'b3', 'b4', 'b5', 'b7', 'r1', 'r2']));
  it('Taste Matches = matches + the read books they vouch for', () => {
    expect(ids('matches')).toEqual(['b1', 'b2', 'r1', 'r2']);
    expect(emphasizedRoles(model, 'matches').get('b1')).toBe('read');
  });
  it('Next Reads = next + their top-2 vouchers', () => {
    expect(ids('next')).toEqual(['b3', 'b4', 'b5', 'b7', 'r1', 'r2']);
    expect(emphasizedRoles(model, 'next').get('r2')).toBe('match');
  });
  it('My Reads = read only', () => expect(ids('reads')).toEqual(['b1', 'b2']));

  it('Taste Matches leaves out a read book no match vouches for', () => {
    // b6 is recommended only by a3, who is not a Taste Match, so it is not emphasized in that pill
    const lone = buildFocusModel(
      computeScoring({ nodes, edges, filter: 'all', items: [{ uid: 'uid-b1', rating: 5 }, { uid: 'uid-b2', rating: 4 }, { uid: 'uid-b6', rating: 5 }] }),
      edges,
    );
    expect(lone.reads).toContain('b6');
    expect(lone.matches).not.toContain('a3');
    expect([...emphasizedRoles(lone, 'matches').keys()]).not.toContain('b6');
    expect([...emphasizedRoles(lone, 'reads').keys()]).toContain('b6');
  });

  it('counts are the primary-role counts per pill', () => {
    expect(model.counts.matches).toBe(2);
    expect(model.counts.next).toBe(4);
    expect(model.counts.reads).toBe(2);
  });

  it('a pin survives a pill change only when it is inside the new set', () => {
    expect(pinSurvives(model, 'reads', 'b1')).toBe(true);
    expect(pinSurvives(model, 'reads', 'r1')).toBe(false);
    expect(pinSurvives(model, 'next', 'b1')).toBe(false);
    expect(pinSurvives(model, 'all', 'b1')).toBe(true);
    expect(pinSurvives(model, 'all', null)).toBe(true);
    expect(pinSurvives(model, 'all', 'b6')).toBe(false);
  });
});

describe('caps 12 / 20 / 40', () => {
  const mkScoring = (m: number, nx: number, r: number) => ({
    matches: Array.from({ length: m }, (_, i) => ({ id: `m${i}`, name: `m${i}`, score: 1, supporting: [] })),
    nextReads: Array.from({ length: nx }, (_, i) => ({ id: `n${i}`, name: `n${i}`, score: 1, provenance: { vouchers: [{ id: `m${i % 3}`, name: 'x', v: 1, edge: {} as RecEdge }], favorites: [], text: '' } })),
    myReads: Array.from({ length: r }, (_, i) => ({ id: `r${i}`, name: `r${i}`, weight: 1, rating: 5 })),
  });

  it('never emphasizes more than 12 matches, 20 next reads and 40 reads (72 in All)', () => {
    const big = buildFocusModel(mkScoring(30, 50, 90), []);
    expect(big.counts).toEqual({ all: 72, matches: 12, next: 20, reads: 40 });
    expect(emphasizedRoles(big, 'all').size).toBe(72);
    expect(emphasizedRoles(big, 'reads').size).toBe(40);
  });
});

describe('pill choice and announcements', () => {
  const counts = { all: 5, matches: 0, next: 2, reads: 3 };
  it('a stored pill applies only while it has something; otherwise All', () => {
    expect(effectivePill('next', counts)).toBe('next');
    expect(effectivePill('matches', counts)).toBe('all');
    expect(effectivePill(null, counts)).toBe('all');
  });

  it('announces the counts of the current view', () => {
    expect(focusAnnouncement(model, 'all')).toBe('Focus on: 2 taste matches, 4 next reads');
    expect(focusAnnouncement(model, 'matches')).toBe('Focus on: 2 taste matches');
    expect(focusAnnouncement(model, 'next')).toBe('Focus on: 4 next reads');
    expect(focusAnnouncement(model, 'reads')).toBe('Focus on: 2 books you have read');
    const only: FocusModel = { ...model, counts: { all: 1, matches: 0, next: 0, reads: 1 } };
    expect(focusAnnouncement(only, 'all')).toBe('Focus on: 1 book you have read');
    const twelve: FocusModel = { ...model, counts: { all: 32, matches: 12, next: 20, reads: 0 } };
    expect(focusAnnouncement(twelve, 'all')).toBe('Focus on: 12 taste matches, 20 next reads');
  });
});

describe('persistence', () => {
  beforeEach(() => localStorage.clear());

  it('stores Focus as "1" and removes the key when off', () => {
    expect(readFocusPref()).toBe(false);
    writeFocusPref(true);
    expect(localStorage.getItem(FOCUS_KEY)).toBe('1');
    expect(readFocusPref()).toBe(true);
    writeFocusPref(false);
    expect(localStorage.getItem(FOCUS_KEY)).toBeNull();
  });

  it('stores the pill and ignores garbage', () => {
    expect(readPillPref()).toBeNull();
    writePillPref('reads');
    expect(localStorage.getItem(FOCUS_PILL_KEY)).toBe('reads');
    expect(readPillPref()).toBe('reads');
    localStorage.setItem(FOCUS_PILL_KEY, 'nonsense');
    expect(readPillPref()).toBeNull();
  });
});
