/** @jest-environment node */
import { SCORING, computeScoring, provenanceText, ratingWeight, type ReadItem, type ScoringInput } from '@/lib/readingList/scoring';
import type { RecEdge, RecNode } from '@/lib/recommendations';

const node = (id: string, type: RecNode['type'], extra: Partial<RecNode> = {}): RecNode => ({ id, uid: `uid-${id}`, type, name: id.toUpperCase(), indie_status: 'indie', hop: 1, ...(type === 'book' ? { author: 'X' } : {}), ...extra });
let n = 0;
const edge = (from: string, to: string, edge_type: RecEdge['edge_type'], relation: RecEdge['relation'] = 'recommends'): RecEdge => ({
  id: `e${++n}`, from, to, relation, edge_type, source_url: `https://s.example/${n}`, date_found: '2026-01-01',
});

// PRD 17 9.8 worked-example graph
const nodes: RecNode[] = [
  node('r1', 'reviewer', { name: 'R1' }), node('r2', 'reviewer', { name: 'R2' }), node('a3', 'author', { name: 'A3' }),
  ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'].map((b) => node(b, 'book', { name: b })),
];
const edges: RecEdge[] = [
  edge('r1', 'b1', 'full-review', 'reviewed-positively'), edge('r1', 'b2', 'blurb', 'blurbed'), edge('r1', 'b3', 'explicit-recommendation'),
  edge('r1', 'b4', 'passing-mention'), edge('r1', 'b7', 'blurb', 'blurbed'),
  edge('r2', 'b1', 'explicit-recommendation'), edge('r2', 'b5', 'full-review', 'reviewed-positively'), edge('r2', 'b7', 'explicit-recommendation'),
  edge('a3', 'b2', 'explicit-recommendation'), edge('a3', 'b6', 'explicit-recommendation'),
];
const item = (id: string, rating: number | null, extra: Partial<ReadItem> = {}): ReadItem => ({ uid: `uid-${id}`, slug: id, rating, ...extra });
const run = (items: ReadItem[], over: Partial<ScoringInput> = {}) => computeScoring({ nodes, edges, items, filter: 'liked', ...over });
const score = (r: { id: string; score: number }[], id: string) => r.find((x) => x.id === id)?.score;

describe('scoring: worked examples (PRD 17, 9.8), to 3 decimals', () => {
  it('example 1, default filter liked', () => {
    const r = run([item('b1', 5), item('b2', 4)]);
    expect(r.effective_filter).toBe('liked');
    expect(r.matches.map((m) => m.id)).toEqual(['r1', 'r2']); // A3 (0.265) is under MIN_MATCH_SCORE
    // PRD prints 0.683 (truncated); exact arithmetic is 0.68354, which rounds to 0.684. Every later figure matches.
    expect(score(r.matches, 'r1')).toBe(0.684);
    expect(score(r.matches, 'r2')).toBeCloseTo(0.354, 3);
    expect(r.nextReads.map((x) => [x.id, x.score])).toEqual([['b3', 0.406], ['b7', 0.383], ['b5', 0.261], ['b4', 0.162]]);
    // b6 is excluded (A3 is not a match); b1 and b2 are already read
    expect(r.nextReads.find((x) => x.id === 'b6')).toBeUndefined();
    const b7 = r.nextReads.find((x) => x.id === 'b7')!;
    expect(b7.provenance.text).toBe('Recommended by R2 & R1, who also recommended your favorite b1.');
    expect(b7.provenance.vouchers.map((v) => v.id)).toEqual(['r2', 'r1']);
    expect(b7.provenance.favorites.map((f) => f.id)).toEqual(['b1']);
    // a single voucher drops the second name
    const b3 = r.nextReads.find((x) => x.id === 'b3')!;
    expect(b3.provenance.vouchers).toHaveLength(1);
    expect(b3.provenance.text).toBe('Recommended by R1, who also recommended your favorites b1 & b2.');
  });

  it('example 2, all filter: default (negative) weights lower R1 to 0.350 and drop b3 as already read', () => {
    const r = run([item('b1', 5), item('b2', 4), item('b3', 1)], { filter: 'all', weights: 'negative' });
    expect(score(r.matches, 'r1')).toBeCloseTo(0.35, 3);
    expect(score(r.matches, 'r2')).toBeCloseTo(0.354, 3);
    expect(r.matches.map((m) => m.id)).toEqual(['r2', 'r1']); // R2 now ranks first
    expect(r.nextReads.map((x) => [x.id, x.score])).toEqual([['b7', 0.339], ['b5', 0.261], ['b4', 0.104]]);
  });

  it('example 2, neutral weights: same as example 1 minus b3', () => {
    const r = run([item('b1', 5), item('b2', 4), item('b3', 1)], { filter: 'all', weights: 'neutral' });
    expect(score(r.matches, 'r1')).toBe(0.684); // PRD prints 0.683 (truncated)
    expect(r.nextReads.map((x) => [x.id, x.score])).toEqual([['b7', 0.383], ['b5', 0.261], ['b4', 0.162]]);
  });

  it.each(['negative', 'neutral'] as const)('example 3 pins 3 stars at 0.15 under both weight sets (%s)', (weights) => {
    const r = run([item('b1', 5), item('b2', 3)], { filter: 'all', weights });
    expect(score(r.matches, 'r1')).toBeCloseTo(0.514, 3);
    expect(score(r.matches, 'r2')).toBeCloseTo(0.354, 3);
    expect(r.matches.find((m) => m.id === 'a3')).toBeUndefined(); // 0.053
  });

  it('weights: the default set is the negative one', () => {
    expect(ratingWeight(1)).toBe(-0.5);
    expect(ratingWeight(2)).toBe(-0.25);
    expect(ratingWeight(3)).toBe(0.15);
    expect(ratingWeight(null)).toBe(0.4);
    expect(ratingWeight(2, 'neutral')).toBe(0);
    expect(SCORING.CAPS).toEqual({ matches: 12, nextReads: 20, myReads: 40 });
  });
});

describe('scoring: filters, fallback and thresholds', () => {
  it('needs at least 2 in-graph books', () => {
    const r = run([item('b1', 5)]);
    expect(r.state).toBe('needs_more');
    expect(r.matches).toEqual([]);
    expect(run([]).state).toBe('needs_more');
  });
  it('falls back to liked + unrated when fewer than 2 liked, only while the choice is not explicit (D19)', () => {
    const items = [item('b1', 5), item('b2', null), item('b3', 2)];
    const auto = run(items);
    expect(auto.fallback).toBe(true);
    expect(auto.effective_filter).toBe('liked_plus_unrated');
    expect(auto.workingCount).toBe(2);
    const explicit = run(items, { filterExplicit: true });
    expect(explicit.fallback).toBe(false);
    expect(explicit.effective_filter).toBe('liked');
    expect(explicit.workingCount).toBe(1); // an explicit choice never auto-changes
  });
  it('the unrated filter uses only unrated books at 0.40', () => {
    const r = run([item('b1', null), item('b2', null), item('b3', 5)], { filter: 'unrated' });
    expect(r.effective_filter).toBe('unrated');
    expect(r.workingCount).toBe(2);
    expect(r.inGraphCount).toBe(3);
  });
  it('archived and unknown items are ignored for scoring; archived books still count as already read', () => {
    const r = run([item('b1', 5), item('b2', 4), item('b3', 5, { archived: true }), { uid: 'uid-gone', rating: 5 }]);
    expect(r.inGraphCount).toBe(2);
    expect(r.nextReads.find((x) => x.id === 'b3')).toBeUndefined(); // archived b3 is on the member's list
    expect(r.nextReads.find((x) => x.id === 'b7')).toBeDefined();
  });
  it('joins by slug when the payload has no uid', () => {
    const noUid = nodes.map(({ uid, ...rest }) => rest as RecNode);
    const r = computeScoring({ nodes: noUid, edges, items: [item('b1', 5), item('b2', 4)], filter: 'liked' });
    expect(r.matches.map((m) => m.id)).toEqual(['r1', 'r2']);
  });
  it('excludes authorship edges and self-promotion', () => {
    const g = [...edges, edge('r1', 'b5', 'authorship', 'co-publishes'), edge('r2', 'b9', 'explicit-recommendation'), edge('r2', 'b9', 'authorship', 'co-publishes')];
    const ns = [...nodes, node('b9', 'book', { name: 'b9' })];
    const r = computeScoring({ nodes: ns, edges: g, items: [item('b1', 5), item('b2', 4)], filter: 'liked' });
    expect(r.nextReads.find((x) => x.id === 'b9')).toBeUndefined(); // R2 self-promotes b9
    // R1's authorship edge to b5 is not a recommendation: b5 stays recommended by R2 alone
    expect(r.nextReads.find((x) => x.id === 'b5')?.provenance.vouchers.map((v) => v.id)).toEqual(['r2']);
  });
  it('caps matches at 12 (30 expanded), next reads at 20 and my reads at 40', () => {
    const ns: RecNode[] = [];
    const es: RecEdge[] = [];
    const items: ReadItem[] = [];
    for (let i = 0; i < 35; i++) {
      ns.push(node(`p${i}`, 'reviewer', { name: `P${String(i).padStart(2, '0')}` }));
      for (const k of ['u1', 'u2']) {
        const id = `${k}_${i}`;
        ns.push(node(id, 'book', { name: id }));
        es.push(edge(`p${i}`, id, 'full-review'));
        items.push(item(id, 5));
      }
      for (let j = 0; j < 2; j++) {
        ns.push(node(`x${i}_${j}`, 'book', { name: `x${i}_${j}` }));
        es.push(edge(`p${i}`, `x${i}_${j}`, 'full-review'));
      }
    }
    const r = computeScoring({ nodes: ns, edges: es, items, filter: 'liked' });
    expect(r.matchesAll).toHaveLength(35);
    expect(r.matches).toHaveLength(12);
    expect(r.matchesMore).toHaveLength(30);
    expect(r.nextReads).toHaveLength(20);
    expect(r.myReads).toHaveLength(40);
  });
  it('is deterministic and ranks ties by name', () => {
    const a = run([item('b1', 5), item('b2', 4)]);
    const b = run([item('b2', 4), item('b1', 5)]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
  it('provenance text', () => {
    expect(provenanceText(['X', 'Y'], ['A', 'B'])).toBe('Recommended by X & Y, who also recommended your favorites A & B.');
    expect(provenanceText(['X'], ['A'])).toBe('Recommended by X, who also recommended your favorite A.');
    expect(provenanceText(['X', 'Y'], [])).toBe('Recommended by X & Y.');
  });
});

describe('self node ("This is me")', () => {
  const base = () => run([item('b1', 5), item('b2', 4)]);

  it('removes the member from their own Taste Matches (every list) and from every voucher', () => {
    expect(base().matches.map((m) => m.id)).toContain('r1');
    const r = run([item('b1', 5), item('b2', 4)], { selfNode: { id: 'uid-r1', slug: 'r1' } });
    for (const list of [r.matches, r.matchesAll, r.matchesMore]) expect(list.map((m) => m.id)).not.toContain('r1');
    expect(r.matches.map((m) => m.id)).toContain('r2');
    for (const nr of r.nextReads) {
      expect(nr.provenance.vouchers.map((v) => v.id)).not.toContain('r1');
      expect(nr.provenance.text).not.toContain('R1');
    }
    // b3 and b4 were only reachable through R1, so they are gone (A3 now matches and brings b6)
    expect(r.nextReads.map((x) => x.id).sort()).toEqual(['b5', 'b6', 'b7']);
  });

  it('matches on the uid alone, on the slug alone, and ignores an unknown node', () => {
    const items = [item('b1', 5), item('b2', 4)];
    expect(run(items, { selfNode: { id: 'uid-r1' } }).matches.map((m) => m.id)).not.toContain('r1');
    expect(run(items, { selfNode: { id: 'not-a-uid', slug: 'r1' } }).matches.map((m) => m.id)).not.toContain('r1');
    expect(run(items, { selfNode: { id: 'ghost', slug: 'ghost' } }).matches.map((m) => m.id)).toContain('r1');
    expect(run(items, { selfNode: null }).matches.map((m) => m.id)).toContain('r1');
  });

  it('does not let the member own recommendations raise the rarity of books for other people (they are out of the pool)', () => {
    const withSelf = run([item('b1', 5), item('b2', 4)], { selfNode: { id: 'uid-r1' } });
    // b1 now has one recommender (R2), so R2 scores on a rarer book than before
    expect(score(withSelf.matches, 'r2')).toBeGreaterThan(score(base().matches, 'r2')!);
  });

  it('an author self node: books they wrote never come back as Next Reads, and they are not their own match', () => {
    const ns = [...nodes, node('me', 'author', { name: 'Me' }), node('mybook', 'book', { name: 'MyBook' })];
    const es = [...edges, edge('me', 'mybook', 'explicit-recommendation', 'co-publishes'), edge('me', 'b1', 'explicit-recommendation'), edge('me', 'b2', 'full-review', 'reviewed-positively'), edge('r1', 'mybook', 'full-review', 'reviewed-positively')];
    const items = [item('b1', 5), item('b2', 4)];
    const without = computeScoring({ nodes: ns, edges: es, items, filter: 'liked' });
    expect(without.matches.map((m) => m.id)).toContain('me');
    expect(without.nextReads.map((x) => x.id)).toContain('mybook');
    const r = computeScoring({ nodes: ns, edges: es, items, filter: 'liked', selfNode: { id: 'uid-me', slug: 'me' } });
    expect(r.matches.map((m) => m.id)).not.toContain('me');
    expect(r.nextReads.map((x) => x.id)).not.toContain('mybook');
  });

  it('changing the self node changes the result immediately (switch A to B)', () => {
    const items = [item('b1', 5), item('b2', 4)];
    const a = run(items, { selfNode: { id: 'uid-r1' } });
    const b = run(items, { selfNode: { id: 'uid-r2' } });
    expect(a.matches.map((m) => m.id)).toContain('r2');
    expect(a.matches.map((m) => m.id)).not.toContain('r1');
    expect(b.matches.map((m) => m.id)).toContain('r1');
    expect(b.matches.map((m) => m.id)).not.toContain('r2');
  });

  it('Focus sets and markers are derived from the scoring, so the member is in none of them', () => {
    const { buildFocusModel, allRoles } = jest.requireActual('@/lib/readingList/focusSets');
    const r = run([item('b1', 5), item('b2', 4)], { selfNode: { id: 'uid-r1' } });
    const m = buildFocusModel(r, edges);
    expect(m.matches).not.toContain('r1');
    expect(m.topVouchers).not.toContain('r1');
    expect([...allRoles(m).keys()]).not.toContain('r1');
    expect(m.vouched.has('r1')).toBe(false);
  });
});
