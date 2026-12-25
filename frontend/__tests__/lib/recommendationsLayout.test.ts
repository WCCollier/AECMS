import { computeStaticLayout, seededRandom } from '@/lib/recommendationsLayout';
import type { RecEdge, RecNode } from '@/lib/recommendations';

const nodes: RecNode[] = [
  { id: 'seed', type: 'reviewer', name: 'Seed', indie_status: 'indie', hop: 0 },
  { id: 'a', type: 'author', name: 'A', indie_status: 'indie', hop: 1 },
  { id: 'b', type: 'book', name: 'B', indie_status: 'indie', hop: 2 },
];
const edges: RecEdge[] = [
  { id: 'e1', from: 'seed', to: 'a', relation: 'recommends', edge_type: 'explicit-recommendation', source_url: 'https://x.test', date_found: 'd' },
  { id: 'e2', from: 'a', to: 'b', relation: 'co-publishes', edge_type: 'authorship', source_url: 'https://x.test', date_found: 'd' },
];

describe('graph layout', () => {
  it('is identical on every run', () => {
    const pos = () => computeStaticLayout(nodes, edges).nodes.map((n) => [n.x, n.y]);
    expect(pos()).toEqual(pos());
  });

  it('puts seeds at the centre and deeper hops further out', () => {
    const [seed, a, b] = computeStaticLayout(nodes, edges).nodes;
    const d = (n: { x: number; y: number }) => Math.hypot(n.x - 500, n.y - 320);
    expect(d(seed)).toBeLessThan(d(a));
    expect(d(a)).toBeLessThan(d(b));
  });

  it('seeded random is repeatable', () => {
    expect(seededRandom(1)()).toBe(seededRandom(1)());
  });
});
