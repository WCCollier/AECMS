import type { RecEdge, RecNode } from './recommendations';

/**
 * Pure maths for the 3D recommendations galaxy: layout, camera and projection.
 * Kept free of React and the canvas so it can be tested and so the render loop stays lean.
 */

export interface Pos3D {
  x: number;
  y: number;
  z: number;
  /** Dot radius in CSS pixels at persp = 1. */
  r: number;
}

export const NODE_COLORS: Record<RecNode['type'], string> = {
  reviewer: '#f59e0b',
  author: '#c084fc',
  book: '#38bdf8',
};

/** Northern hemisphere only: ~4.6 deg above the ecliptic up to ~87 deg (near the North Pole). */
export const PITCH_MIN = 0.08;
export const PITCH_MAX = 1.52;
export const PITCH_DEFAULT = 0.21; // ~12 deg
/** Almost subliminal idle drift: ~1 deg/s, one full turn in about 6 minutes. */
export const IDLE_YAW_RAD_PER_SEC = 0.018;
export const CAM_DIST = 3.05;

export function clampPitch(p: number): number {
  return Math.max(PITCH_MIN, Math.min(PITCH_MAX, p));
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shortestAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/** The yaw that swings a point at (x, z) straight to +Z (front, closest to the viewer). */
export function yawToFront(p: Pick<Pos3D, 'x' | 'z'>): number {
  return -Math.atan2(p.x, p.z);
}

/**
 * Even 360-degree placement: each band gets golden-angle spacing, so nodes spread all the way
 * around the core instead of clustering toward one neighbour. Seeds and hop-0 nodes form the core.
 * The result is re-centred on its centroid so the galactic core sits at (0, 0, 0).
 */
export function buildGalaxyLayout(nodes: RecNode[], edges: RecEdge[], seeds: string[] = []): Map<string, Pos3D> {
  const rand = mulberry32(20261225);
  const pos = new Map<string, Pos3D>();
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const seedSet = new Set(seeds);

  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
  }

  const isCore = (n: RecNode) => seedSet.has(n.id) || n.hop === 0;
  const core = nodes.filter(isCore);
  const hop1 = nodes.filter((n) => !isCore(n) && n.hop <= 1);
  const outer = nodes.filter((n) => !isCore(n) && n.hop > 1);

  const placeBand = (list: RecNode[], rMin: number, rMax: number, ySpread: number, twist: number, offset: number) => {
    const order = [...list].sort((a, b) => a.id.localeCompare(b.id));
    order.forEach((n, i) => {
      const angle = offset + i * GOLDEN_ANGLE + (rand() - 0.5) * 0.18;
      const frac = (i + 0.5) / Math.max(1, order.length);
      const radius = rMin + (rMax - rMin) * Math.sqrt(frac) * (0.92 + rand() * 0.08);
      const a2 = angle + radius * twist;
      const y = (rand() - 0.5) * ySpread;
      const d = deg.get(n.id) ?? 1;
      const r = n.type === 'reviewer' ? 4.0 : n.type === 'author' ? Math.min(4.2, 2.5 + d * 0.22) : Math.min(3.8, 2.1 + d * 0.25);
      pos.set(n.id, { x: Math.cos(a2) * radius, y, z: Math.sin(a2) * radius, r });
    });
  };

  placeBand(core, 0.0, 0.12, 0.04, 0, 0.3);
  placeBand(hop1, 0.26, 0.74, 0.08, 0.55, 0);
  placeBand(outer, 0.72, 1.04, 0.1, 0.7, 1.1);

  let mx = 0;
  let my = 0;
  let mz = 0;
  for (const p of pos.values()) {
    mx += p.x;
    my += p.y;
    mz += p.z;
  }
  const count = Math.max(1, pos.size);
  mx /= count;
  my /= count;
  mz /= count;
  for (const p of pos.values()) {
    p.x -= mx;
    p.y -= my;
    p.z -= mz;
  }
  return pos;
}

export interface Camera {
  yaw: number;
  pitch: number;
}

export interface View {
  width: number;
  height: number;
  /** One uniform scale (px per layout unit) used for both axes. */
  scale: number;
  cx: number;
  cy: number;
}

/** Widest radius of the flat disk; the single isotropic scale is derived from it. */
export function maxDiskRadius(layout: Iterable<Pos3D>): number {
  let m = 0.001;
  for (const p of layout) m = Math.max(m, Math.hypot(p.x, p.z));
  return m;
}

/**
 * One uniform scale from the viewport width only: no vertical compression and no height clamp.
 * Toward a polar view the disk stays a true circle and clips cleanly at the canvas edges.
 */
export function makeView(width: number, height: number, maxDiskX: number): View {
  return { width, height, scale: (width * 0.45) / maxDiskX, cx: width * 0.5, cy: height * 0.52 };
}

export interface Projected {
  sx: number;
  sy: number;
  /** Depth toward the viewer (larger = nearer). */
  z: number;
  persp: number;
}

const OUT: Projected = { sx: 0, sy: 0, z: 0, persp: 1 };

/**
 * Yaw about the vertical axis, then pitch above the ecliptic. The near edge (+rz) projects below the
 * centre, the far edge above it, and +y projects upward. Writes into `out` to avoid per-point allocation.
 */
export function project(x: number, y: number, z: number, yaw: number, pitch: number, view: View, out: Projected = OUT): Projected {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  return projectTrig(x, y, z, cosY, sinY, cosP, sinP, view, out);
}

/** Same as `project` with the trigonometry hoisted, for the per-frame loop. */
export function projectTrig(x: number, y: number, z: number, cosY: number, sinY: number, cosP: number, sinP: number, view: View, out: Projected = OUT): Projected {
  const rx = x * cosY + z * sinY;
  const rz = -x * sinY + z * cosY;
  const ry = -(y * cosP - rz * sinP);
  const fz = y * sinP + rz * cosP;
  const persp = CAM_DIST / Math.max(0.6, CAM_DIST - fz);
  out.sx = view.cx + rx * view.scale * persp;
  out.sy = view.cy + ry * view.scale * persp;
  out.z = fz;
  out.persp = persp;
  return out;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** Screen-space hit radii (CSS px). */
export const PICK_MAX_TIGHT = 18;
export const PICK_BASE_TIGHT = 12;
/** Widened radius for highlighted neighbours of the selected node, by input device. */
export const PICK_NEIGHBOUR_RADIUS: Record<'touch' | 'pen' | 'mouse', number> = { touch: 28, pen: 22, mouse: 18 };
/** Pointer travel beyond which a press becomes a drag rather than a tap. */
export const TAP_SLOP_PX: Record<'touch' | 'pen' | 'mouse', number> = { touch: 8, pen: 4, mouse: 2 };

export function pointerKind(pointerType: string | undefined): 'touch' | 'pen' | 'mouse' {
  return pointerType === 'touch' ? 'touch' : pointerType === 'pen' ? 'pen' : 'mouse';
}

export interface PickInput {
  /** Pointer position in canvas CSS px. */
  x: number;
  y: number;
  /** Projected screen position, dot radius and depth (larger z = nearer) per node index. */
  sx: ArrayLike<number>;
  sy: ArrayLike<number>;
  sz: ArrayLike<number>;
  pr: ArrayLike<number>;
  /** Index of the selected node, or -1. */
  active: number;
  /** Non-zero for the selected node and its immediate neighbours (the highlighted set). */
  nb: ArrayLike<number>;
  /**
   * Focus mode only: non-zero for each emphasized node, index-aligned like `nb`. Omitted (or all zero) leaves
   * picking exactly as it was before Focus existed.
   */
  focus?: ArrayLike<number>;
  pointerType?: string;
}

/**
 * Which node a pointer position selects, or -1 for empty space.
 *
 * - Nothing selected: the tight rule, the nearest node within max(12, dotRadius + 8) and 18 px.
 * - A node selected:
 *   1. A direct hit on the selected node (tight rule) wins, so tapping it still unpins it.
 *   2. Otherwise a highlighted neighbour within the widened radius (28 touch / 22 pen / 18 mouse)
 *      wins even when a dimmed star is nearer. Overlaps resolve by nearest d / radius, then by the
 *      node closer to the viewer.
 *   3. Otherwise (Focus only, with or without a selection) the nearest emphasized `focus` node within the
 *      same widened radius, ranked by d / radius then by the node closer to the viewer. Neighbours of the
 *      selection always win over focus nodes; the selected node itself is never re-picked by this widening.
 *   4. Otherwise the tight rule across every node, dimmed stars included, so a clean hit on a
 *      dimmed star switches the selection to it.
 */
export function pickNode(p: PickInput): number {
  const n = p.sx.length;
  const tightHit = (i: number) => {
    const d = Math.hypot(p.sx[i] - p.x, p.sy[i] - p.y);
    return d < Math.max(PICK_BASE_TIGHT, p.pr[i] + 8) && d < PICK_MAX_TIGHT ? d : -1;
  };

  if (p.active >= 0 && tightHit(p.active) >= 0) return p.active;

  if (p.active >= 0) {
    const R = PICK_NEIGHBOUR_RADIUS[pointerKind(p.pointerType)];
    let best = -1;
    let bestNorm = Infinity;
    for (let i = 0; i < n; i++) {
      if (i === p.active || !p.nb[i]) continue;
      const norm = Math.hypot(p.sx[i] - p.x, p.sy[i] - p.y) / R;
      if (norm >= 1) continue;
      if (norm < bestNorm || (norm === bestNorm && p.sz[i] > p.sz[best])) {
        bestNorm = norm;
        best = i;
      }
    }
    if (best >= 0) return best;
  }

  if (p.focus) {
    const R = PICK_NEIGHBOUR_RADIUS[pointerKind(p.pointerType)];
    let best = -1;
    let bestNorm = Infinity;
    for (let i = 0; i < n; i++) {
      if (i === p.active || !p.focus[i]) continue;
      const norm = Math.hypot(p.sx[i] - p.x, p.sy[i] - p.y) / R;
      if (norm >= 1) continue;
      if (norm < bestNorm || (norm === bestNorm && p.sz[i] > p.sz[best])) {
        bestNorm = norm;
        best = i;
      }
    }
    if (best >= 0) return best;
  }

  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < n; i++) {
    const d = tightHit(i);
    if (d >= 0 && (d < bestDist || (d === bestDist && p.sz[i] > p.sz[best]))) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}
