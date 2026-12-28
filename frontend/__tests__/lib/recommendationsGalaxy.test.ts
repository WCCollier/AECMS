import {
  CAM_DIST, IDLE_YAW_RAD_PER_SEC, NODE_COLORS, PITCH_DEFAULT, PITCH_MAX, PITCH_MIN,
  buildGalaxyLayout, clampPitch, makeView, maxDiskRadius, pickNode, project, shortestAngleDiff, yawToFront,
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

describe('pickNode', () => {
  // Nodes laid out on a line at y = 0; x listed below. pr = 3 everywhere, so the tight radius is 12 px.
  const mkPick = (xs: number[], o: { active?: number; nb?: number[]; z?: number[]; pointerType?: string; at: number; y?: number }) =>
    pickNode({
      x: o.at,
      y: o.y ?? 0,
      sx: xs,
      sy: xs.map(() => 0),
      sz: o.z ?? xs.map(() => 0),
      pr: xs.map(() => 3),
      active: o.active ?? -1,
      nb: xs.map((_, i) => (i === o.active || (o.nb ?? []).includes(i) ? 1 : 0)),
      pointerType: o.pointerType,
    });

  it('keeps the tight radius when nothing is selected', () => {
    expect(mkPick([100], { at: 111 })).toBe(0);
    expect(mkPick([100], { at: 113 })).toBe(-1); // beyond max(12, pr + 8)
    expect(mkPick([100, 108], { at: 106 })).toBe(1); // nearest wins
    expect(mkPick([100], { at: 111, pointerType: 'touch' })).toBe(0);
    expect(mkPick([100], { at: 115, pointerType: 'touch' })).toBe(-1);
  });

  it('picks a highlighted neighbour beyond the old radius, wider for touch than for mouse', () => {
    const o = { active: 0, nb: [1] };
    expect(mkPick([0, 100], { ...o, at: 117, pointerType: 'mouse' })).toBe(1);
    expect(mkPick([0, 100], { ...o, at: 119, pointerType: 'mouse' })).toBe(-1);
    expect(mkPick([0, 100], { ...o, at: 126, pointerType: 'touch' })).toBe(1);
    expect(mkPick([0, 100], { ...o, at: 129, pointerType: 'touch' })).toBe(-1);
    expect(mkPick([0, 100], { ...o, at: 120, pointerType: 'pen' })).toBe(1);
  });

  it('prefers a highlighted neighbour over a closer dimmed star', () => {
    // neighbour 20 px away, dimmed star 4 px away; touch widened radius covers the neighbour only
    expect(mkPick([0, 100, 116], { active: 0, nb: [1], at: 120, pointerType: 'touch' })).toBe(1);
  });

  it('resolves overlapping neighbours by normalised distance, then depth', () => {
    expect(mkPick([0, 100, 110], { active: 0, nb: [1, 2], at: 107, pointerType: 'touch' })).toBe(2);
    expect(mkPick([0, 100, 110], { active: 0, nb: [1, 2], at: 105, pointerType: 'touch', z: [0, 0, 0] })).toBe(1);
    // exact tie at 105: nearer to the viewer (larger z) wins
    expect(mkPick([0, 100, 110], { active: 0, nb: [1, 2], at: 105, pointerType: 'touch', z: [0, 0.2, 0.9] })).toBe(2);
    expect(mkPick([0, 100, 110], { active: 0, nb: [1, 2], at: 105, pointerType: 'touch', z: [0, 0.9, 0.2] })).toBe(1);
  });

  it('keeps the tight radius on the selected node, which beats a nearby neighbour', () => {
    expect(mkPick([100, 125], { active: 0, nb: [1], at: 105 })).toBe(0);
    // outside the selected node's tight radius, a neighbour's widened radius wins
    expect(mkPick([100, 125], { active: 0, nb: [1], at: 114, pointerType: 'touch' })).toBe(1);
    expect(mkPick([100], { active: 0, at: 125, pointerType: 'touch' })).toBe(-1); // no widening for the selected node
  });

  it('selects a dimmed star that is cleanly hit when no neighbour is in the widened range', () => {
    expect(mkPick([0, 300, 500], { active: 0, nb: [1], at: 505, pointerType: 'touch' })).toBe(2);
  });

  it('returns -1 for empty space, selection or not', () => {
    expect(mkPick([0, 100], { at: 500 })).toBe(-1);
    expect(mkPick([0, 100], { active: 0, nb: [1], at: 500, pointerType: 'touch' })).toBe(-1);
  });
});

describe('pickNode with focus (Graph Focus, PRD 17 10.4)', () => {
  // Same line layout as above: pr = 3 everywhere (tight radius 12 px), widened radius 28 touch / 22 pen / 18 mouse.
  const mk = (xs: number[], o: { focus?: number[]; active?: number; nb?: number[]; z?: number[]; pointerType?: string; at: number }) =>
    pickNode({
      x: o.at,
      y: 0,
      sx: xs,
      sy: xs.map(() => 0),
      sz: o.z ?? xs.map(() => 0),
      pr: xs.map(() => 3),
      active: o.active ?? -1,
      nb: xs.map((_, i) => (i === o.active || (o.nb ?? []).includes(i) ? 1 : 0)),
      focus: o.focus ? xs.map((_, i) => (o.focus!.includes(i) ? 1 : 0)) : undefined,
      pointerType: o.pointerType,
    });

  it('a focus node beats a nearer dimmed star, with or without a selection', () => {
    // focus node 20 px away, dimmed star 4 px away (inside its tight radius)
    expect(mk([100, 116], { focus: [0], at: 120, pointerType: 'touch' })).toBe(0);
    expect(mk([0, 100, 116], { focus: [1], active: 0, at: 120, pointerType: 'touch' })).toBe(1);
  });

  it('a dimmed star is still picked on a tight hit when no focus node is in range', () => {
    expect(mk([100, 300], { focus: [0], at: 305, pointerType: 'touch' })).toBe(1);
    expect(mk([100, 300], { focus: [0], at: 305 })).toBe(1);
  });

  it('respects each pointer kind: touch 28, pen 22, mouse 18, upper bound exclusive', () => {
    for (const [kind, r] of [['touch', 28], ['pen', 22], ['mouse', 18]] as const) {
      expect(mk([100, 100 + r + 40], { focus: [0], at: 100 + r - 1, pointerType: kind })).toBe(0);
      expect(mk([100, 100 + r + 40], { focus: [0], at: 100 + r, pointerType: kind })).toBe(-1);
    }
    // an unknown pointer type is a mouse
    expect(mk([100], { focus: [0], at: 118 })).toBe(-1);
    expect(mk([100], { focus: [0], at: 117 })).toBe(0);
  });

  it('neighbours of the selection take precedence over focus nodes, even when the focus node is nearer', () => {
    // active 0; neighbour 1 is 20 px from the tap, focus node 2 is 5 px away
    expect(mk([0, 100, 115], { active: 0, nb: [1], focus: [2], at: 120, pointerType: 'touch' })).toBe(1);
    // with no neighbour in range the focus node wins
    expect(mk([0, 200, 115], { active: 0, nb: [1], focus: [2], at: 120, pointerType: 'touch' })).toBe(2);
  });

  it('resolves overlapping focus nodes by distance over radius, then by depth', () => {
    expect(mk([100, 110], { focus: [0, 1], at: 107, pointerType: 'touch' })).toBe(1);
    expect(mk([100, 110], { focus: [0, 1], at: 105, pointerType: 'touch', z: [0, 0.9] })).toBe(1);
    expect(mk([100, 110], { focus: [0, 1], at: 105, pointerType: 'touch', z: [0.9, 0.2] })).toBe(0);
  });

  it('does not widen the selected node itself, and keeps its tight hit first', () => {
    expect(mk([100, 140], { active: 0, focus: [0, 1], at: 105 })).toBe(0);
    // 20 px from the selected node (outside its tight radius): it is not re-picked by the focus widening
    expect(mk([100], { active: 0, focus: [0], at: 120, pointerType: 'touch' })).toBe(-1);
  });

  it('an empty focus array behaves exactly like an omitted one', () => {
    const cases: Parameters<typeof mk>[1][] = [
      { at: 111 },
      { at: 113 },
      { active: 0, nb: [1], at: 117, pointerType: 'mouse' },
      { active: 0, nb: [1], at: 129, pointerType: 'touch' },
      { active: 0, nb: [1], at: 505, pointerType: 'touch' },
    ];
    const xs = [0, 100, 500];
    for (const c of cases) expect(mk(xs, { ...c, focus: [] })).toBe(mk(xs, c));
  });
});

