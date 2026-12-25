import { forceCenter, forceLink, forceManyBody, forceRadial, forceSimulation, type Simulation } from 'd3-force';
import type { RecEdge, RecNode } from './recommendations';

export const LAYOUT_W = 1000;
export const LAYOUT_H = 640;
export const LAYOUT_TICKS = 180;
const RING = 105;

export interface LayoutNode extends RecNode {
  x: number;
  y: number;
  vx?: number;
  vy?: number;
}
export interface LayoutLink {
  source: LayoutNode;
  target: LayoutNode;
  edge: RecEdge;
}

/** Small seeded generator (mulberry32): the same data always lays out the same way. */
export function seededRandom(seed = 0x5eed): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GraphLayout {
  nodes: LayoutNode[];
  links: LayoutLink[];
  sim: Simulation<LayoutNode, undefined>;
}

/** Builds a stopped simulation; the caller decides how many ticks to run and when. */
export function createLayout(nodes: RecNode[], edges: RecEdge[]): GraphLayout {
  const rand = seededRandom();
  const cx = LAYOUT_W / 2;
  const cy = LAYOUT_H / 2;
  const laid: LayoutNode[] = nodes.map((n) => {
    const angle = rand() * Math.PI * 2;
    const r = n.hop * RING;
    return { ...n, x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
  });
  const byId = new Map(laid.map((n) => [n.id, n]));
  const links: LayoutLink[] = edges
    .filter((e) => byId.has(e.from) && byId.has(e.to))
    .map((e) => ({ source: byId.get(e.from)!, target: byId.get(e.to)!, edge: e }));

  const sim = forceSimulation<LayoutNode>(laid)
    .randomSource(rand)
    .force('link', forceLink<LayoutNode, LayoutLink>(links).distance(60).strength(0.15))
    .force('charge', forceManyBody<LayoutNode>().strength(-45))
    .force('center', forceCenter(cx, cy))
    .force('radial', forceRadial<LayoutNode>((n) => n.hop * RING, cx, cy).strength(0.6))
    .stop();
  return { nodes: laid, links, sim };
}

/** The finished layout, computed synchronously. */
export function computeStaticLayout(nodes: RecNode[], edges: RecEdge[], ticks = LAYOUT_TICKS): GraphLayout {
  const layout = createLayout(nodes, edges);
  layout.sim.tick(ticks);
  return layout;
}
