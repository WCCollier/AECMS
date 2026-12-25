import {
  CAM_DIST, IDLE_YAW_RAD_PER_SEC, NODE_COLORS, PITCH_DEFAULT, PITCH_MAX, PITCH_MIN,
  buildGalaxyLayout, clampPitch, makeView, maxDiskRadius, project, shortestAngleDiff, yawToFront,
} from '@/lib/recommendationsGalaxy';
import type { RecEdge, RecNode } from '@/lib/recommendations';

const mk = (n: number): RecNode[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `n${String(i).padStart(3, '0')}`,
    type: (i % 3 === 0 ? 'reviewer' : i % 3 === 1 ? 'author' : 'book') as RecNode['type'],
    name: `N${i}`,
    indie_status: 'indie' as const,
    hop: i < 3 ? 0 : i < 40 ? 1 : 3,
  }));
const nodes = mk(200);
const edges: RecEdge[] = nodes.slice(3).map((n, i) => ({
  id: `e${i}`, from: nodes[i % 3].id, to: n.id, relation: 'recommends', edge_type: 'full-review', source_url: 'https://x.test', date_found: 'd',
}));

describe('galaxy layout', () => {
  it('is deterministic', () => {
    const a = [...buildGalaxyLayout(nodes, edges, ['n000']).values()].map((p) => [p.x, p.y, p.z]);
    const b = [...buildGalaxyLayout(nodes, edges, ['n000']).values()].map((p) => [p.x, p.y, p.z]);
    expect(a).toEqual(b);
  });

  it('is centred on the origin', () => {
    const ps = [...buildGalaxyLayout(nodes, edges, []).values()];
    const mean = (f: (p: (typeof ps)[number]) => number) => ps.reduce((s, p) => s + f(p), 0) / ps.length;
    expect(mean((p) => p.x)).toBeCloseTo(0, 6);
    expect(mean((p) => p.y)).toBeCloseTo(0, 6);
    expect(mean((p) => p.z)).toBeCloseTo(0, 6);
  });

  it('spreads nodes evenly around all four quadrants, with thin vertical noise', () => {
    const ps = [...buildGalaxyLayout(nodes, edges, []).values()];
    const q = [0, 0, 0, 0];
    for (const p of ps) q[(p.x >= 0 ? 1 : 0) + (p.z >= 0 ? 2 : 0)]++;
    for (const c of q) expect(c).toBeGreaterThan(ps.length * 0.18);
    expect(Math.max(...ps.map((p) => Math.abs(p.y)))).toBeLessThan(0.2);
  });

  it('puts core nodes (seeds, hop 0) nearest the middle', () => {
    const layout = buildGalaxyLayout(nodes, edges, ['n010']);
    const r = (id: string) => Math.hypot(layout.get(id)!.x, layout.get(id)!.z);
    expect(r('n010')).toBeLessThan(0.35);
    expect(r('n000')).toBeLessThan(0.35);
    expect(r('n150')).toBeGreaterThan(0.4);
  });

  it('colours nodes by type only, with no seed colour', () => {
    expect(NODE_COLORS).toEqual({ reviewer: '#f59e0b', author: '#c084fc', book: '#38bdf8' });
  });
});

describe('camera and projection', () => {
  it('clamps pitch to the northern hemisphere', () => {
    expect(PITCH_MIN).toBe(0.08);
    expect(PITCH_MAX).toBe(1.52);
    expect(PITCH_DEFAULT).toBe(0.21);
    expect(clampPitch(-1)).toBe(0.08);
    expect(clampPitch(9)).toBe(1.52);
    expect(clampPitch(0.5)).toBe(0.5);
  });

  it('drifts about one degree per second', () => {
    expect(IDLE_YAW_RAD_PER_SEC).toBe(0.018);
    expect((2 * Math.PI) / IDLE_YAW_RAD_PER_SEC / 60).toBeGreaterThan(5.5);
  });

  it('uses one isotropic scale from the width alone', () => {
    const v = makeView(800, 118, 1);
    const tall = makeView(800, 380, 1);
    expect(v.scale).toBeCloseTo(360);
    expect(tall.scale).toBe(v.scale); // height never changes the scale
    expect(maxDiskRadius([{ x: 3, y: 0, z: 4, r: 1 }])).toBe(5);
  });

  it('projects the near edge below centre, the far edge above, and +y upward', () => {
    const v = makeView(800, 300, 1);
    const near = project(0, 0, 1, 0, 0.5, v);
    expect(near.sy).toBeGreaterThan(v.cy);
    expect(near.z).toBeGreaterThan(0);
    const far = project(0, 0, -1, 0, 0.5, v);
    expect(far.sy).toBeLessThan(v.cy);
    expect(project(0, 0.5, 0, 0, 0.5, v).sy).toBeLessThan(v.cy);
  });

  it('shows the ecliptic as a true circle at the pole, with no vertical squash', () => {
    const v = makeView(800, 118, 1);
    const east = project(1, 0, 0, 0, PITCH_MAX, v, { sx: 0, sy: 0, z: 0, persp: 1 });
    const eastX = east.sx - v.cx;
    const north = { ...project(0, 0, -1, 0, PITCH_MAX, v, { sx: 0, sy: 0, z: 0, persp: 1 }) };
    const northY = v.cy - north.sy;
    expect(Math.abs(northY / eastX)).toBeGreaterThan(0.9); // ~1 at the pole (perspective aside)
    expect(CAM_DIST).toBeGreaterThan(1);
  });

  it('spins a node to the front', () => {
    const p = { x: 0.7, z: -0.3 };
    const v = makeView(800, 300, 1);
    const r = project(p.x, 0, p.z, yawToFront(p), 0.2, v);
    expect(r.sx).toBeCloseTo(v.cx, 5);
    expect(r.z).toBeGreaterThan(0);
  });

  it('turns the short way round', () => {
    expect(shortestAngleDiff(0.1, 2 * Math.PI - 0.1)).toBeCloseTo(-0.2, 6);
  });
});
