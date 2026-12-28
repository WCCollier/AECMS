'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { RecEdge, RecNode } from '@/lib/recommendations';
import {
  IDLE_YAW_RAD_PER_SEC,
  NODE_COLORS,
  PITCH_DEFAULT,
  buildGalaxyLayout,
  clampPitch,
  makeView,
  maxDiskRadius,
  TAP_SLOP_PX,
  mulberry32,
  pickNode,
  pointerKind,
  projectTrig,
  shortestAngleDiff,
  truncate,
  yawToFront,
  type Projected,
} from '@/lib/recommendationsGalaxy';
import { isVouchingEdge, type FocusRole } from '@/lib/readingList/focusSets';
import { AMBIENT_MARKER_ALPHA, MARKER_COLOR, drawMarker, markerPulse } from '@/lib/recommendationsMarkers';

export interface ReadoutInfo {
  name: string;
  author?: string;
  connections: number;
  pinned: boolean;
}

interface Props {
  nodes: RecNode[];
  edges: RecEdge[];
  seeds: string[];
  /** Pinned or catalogue-hovered node: lit, labelled and spun to the front. */
  activeId: string | null;
  readout: ReadoutInfo | null;
  /** Drawer height in px. */
  height: number;
  /** False while the drawer is collapsed: the render loop stops, the camera is kept. */
  visible: boolean;
  /** True while a node is pinned: idle rotation stays paused, even after a press or drag. */
  pinned?: boolean;
  /** A click on a node (id) or on empty space (null). */
  onCanvasClick: (id: string | null) => void;
  /** Graph Focus on: the emphasized set is lit, everything else dims, and picking prefers emphasized nodes. */
  focusEnabled?: boolean;
  /**
   * Role per node id. Ambient: every personalized node (markers at reduced opacity, no dimming).
   * Focus: the emphasized set of the current pill. Absent for signed-out viewers and when the reading list is off.
   */
  focusRoles?: Map<string, FocusRole>;
}

const ROLE_CODE: Record<FocusRole, number> = { read: 1, match: 2, next: 3 };
const CODE_ROLE: FocusRole[] = ['read', 'read', 'match', 'next'];

const EDGE_AU = 0; // authorship
const EDGE_PM = 1; // passing mention
const EDGE_REC = 2; // review / recommendation / blurb
const BUCKETS = 6;

const pillBase = {
  pointerEvents: 'auto' as const,
  background: 'rgba(9, 14, 31, 0.78)',
  border: '1px solid rgba(148, 163, 184, 0.22)',
  display: 'flex',
  alignItems: 'center' as const,
};

const toggleBtn = (size: number) => ({
  flexShrink: 0,
  background: 'transparent',
  border: 'none',
  color: '#94a3b8',
  fontSize: size,
  lineHeight: '12px',
  padding: '0 2px',
  cursor: 'pointer',
});

/**
 * The 3D galaxy: golden-angle disk around the core, northern-hemisphere camera, one isotropic scale.
 * Hovering a node only semi-highlights it; clicking reports to the parent, which pins it and spins it to the front.
 */
export default function GalaxyCanvas({ nodes, edges, seeds, activeId, readout, height, visible, pinned = false, onCanvasClick, focusEnabled = false, focusRoles }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [showReadout, setShowReadout] = useState(true);
  const [showLegend, setShowLegend] = useState(true);

  const cam = useRef({ yaw: 0.35, pitch: PITCH_DEFAULT, targetYaw: null as number | null, dragging: false, lastX: 0, lastY: 0, downX: 0, downY: 0, moved: false });
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const hoverRef = useRef<number>(-1); // canvas-only hover: semi-highlight, never selection
  const hitRef = useRef<{ sx: Float32Array; sy: Float32Array; sz: Float32Array; pr: Float32Array } | null>(null);
  const hasRoles = !!focusRoles && focusRoles.size > 0;

  // Flat, index-based copies of the data so the frame loop allocates almost nothing.
  const model = useMemo(() => {
    const layout = buildGalaxyLayout(nodes, edges, seeds);
    const n = nodes.length;
    const index = new Map<string, number>();
    const lx = new Float32Array(n);
    const ly = new Float32Array(n);
    const lz = new Float32Array(n);
    const lr = new Float32Array(n);
    const color: string[] = [];
    nodes.forEach((node, i) => {
      index.set(node.id, i);
      const p = layout.get(node.id);
      lx[i] = p?.x ?? 0;
      ly[i] = p?.y ?? 0;
      lz[i] = p?.z ?? 0;
      lr[i] = p?.r ?? 3;
      color.push(NODE_COLORS[node.type]);
    });
    const ea: number[] = [];
    const eb: number[] = [];
    const ek: number[] = [];
    const ev: boolean[] = []; // endorsement (not authorship / co-publishing): can be a vouching edge in Focus
    const adj: number[][] = nodes.map(() => []);
    for (const e of edges) {
      const a = index.get(e.from);
      const b = index.get(e.to);
      if (a === undefined || b === undefined) continue;
      const k = e.edge_type === 'authorship' ? EDGE_AU : e.edge_type === 'passing-mention' ? EDGE_PM : EDGE_REC;
      const id = ea.length;
      ea.push(a);
      eb.push(b);
      ek.push(k);
      ev.push(isVouchingEdge(e));
      adj[a].push(id);
      adj[b].push(id);
    }
    const stars = (() => {
      const rand = mulberry32(99173);
      return Array.from({ length: 85 }, () => ({ x: rand(), y: rand(), s: 0.6 + rand() * 1.1, a: 0.12 + rand() * 0.35 }));
    })();
    return { layout, index, lx, ly, lz, lr, color, ea, eb, ek, ev, adj, stars, maxDisk: maxDiskRadius(layout.values()) };
  }, [nodes, edges, seeds]);

  // The active node, its neighbours and its edges, resolved once per change (not per frame).
  const lit = useRef<{ id: number; nb: Uint8Array; edges: number[] }>({ id: -1, nb: new Uint8Array(0), edges: [] });
  useEffect(() => {
    const i = activeId ? model.index.get(activeId) ?? -1 : -1;
    const nb = new Uint8Array(nodes.length);
    if (i >= 0) {
      nb[i] = 1;
      for (const e of model.adj[i]) {
        nb[model.ea[e]] = 1;
        nb[model.eb[e]] = 1;
      }
      lit.current = { id: i, nb, edges: model.adj[i] };
      cam.current.targetYaw = yawToFront({ x: model.lx[i], z: model.lz[i] });
    } else {
      lit.current = { id: -1, nb, edges: [] };
      cam.current.targetYaw = null;
    }
  }, [activeId, model, nodes.length]);

  // Per-change (not per-frame) Focus data: role codes per node index, the emphasized flags, and the vouching edges to draw.
  const focusData = useRef<{ role: Uint8Array; emph: Uint8Array; edges: number[]; on: boolean }>({ role: new Uint8Array(0), emph: new Uint8Array(0), edges: [], on: false });
  useEffect(() => {
    const role = new Uint8Array(nodes.length);
    const emph = new Uint8Array(nodes.length);
    if (focusRoles) {
      for (const [id, r] of focusRoles) {
        const i = model.index.get(id);
        if (i === undefined) continue;
        role[i] = ROLE_CODE[r];
        if (focusEnabled) emph[i] = 1;
      }
    }
    const fe: number[] = [];
    if (focusEnabled) {
      for (let e = 0; e < model.ea.length; e++) {
        if (!model.ev[e]) continue;
        const a = model.ea[e];
        const b = model.eb[e];
        // person (match) to the book (read or next) it vouches for, both emphasized
        if (emph[a] && emph[b] && role[a] === ROLE_CODE.match && role[b] !== ROLE_CODE.match) fe.push(e);
      }
    }
    focusData.current = { role, emph, edges: fe, on: focusEnabled };
  }, [focusRoles, focusEnabled, model, nodes.length]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !container || !ctx) return;

    const reducedMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const N = nodes.length;
    const sx = new Float32Array(N);
    const sy = new Float32Array(N);
    const sz = new Float32Array(N);
    const pr = new Float32Array(N);
    const order = Array.from({ length: N }, (_, i) => i);
    hitRef.current = { sx, sy, sz, pr };
    const out: Projected = { sx: 0, sy: 0, z: 0, persp: 1 };

    let width = container.clientWidth || 900;
    let height2 = container.clientHeight || 240;
    let bg: HTMLCanvasElement | null = null;

    // Deep-space backdrop and starfield are drawn once per resize, then blitted each frame.
    const paintBackdrop = (dpr: number) => {
      bg = document.createElement('canvas');
      bg.width = Math.round(width * dpr);
      bg.height = Math.round(height2 * dpr);
      const b = bg.getContext('2d');
      if (!b) return;
      b.setTransform(dpr, 0, 0, dpr, 0, 0);
      const g = b.createRadialGradient(width * 0.5, height2 * 0.52, 12, width * 0.5, height2 * 0.52, Math.max(width * 0.62, height2 * 0.9));
      g.addColorStop(0, '#111936');
      g.addColorStop(0.55, '#090e1f');
      g.addColorStop(1, '#050711');
      b.fillStyle = g;
      b.fillRect(0, 0, width, height2);
      for (const st of model.stars) {
        b.fillStyle = `rgba(210, 224, 255, ${st.a.toFixed(2)})`;
        b.fillRect(st.x * width, st.y * height2, st.s, st.s);
      }
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = container.clientWidth || 900;
      height2 = container.clientHeight || 240;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height2 * dpr);
      canvas.style.width = width + 'px';
      canvas.style.height = height2 + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintBackdrop(dpr);
    };
    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(container);

    // Edge batches: [kind][depth bucket] -> one path each, so ~12 strokes instead of one per edge.
    const batch: Path2D[][] = [];
    const E = model.ea.length;
    let rafId = 0;
    let lastTs = 0;

    const render = (ts: number) => {
      const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 1 / 60;
      lastTs = ts;
      const c = cam.current;
      if (!c.dragging) {
        if (c.targetYaw !== null) {
          const diff = shortestAngleDiff(c.yaw, c.targetYaw);
          if (reducedMotion || Math.abs(diff) < 0.002) c.yaw = c.targetYaw;
          else c.yaw += diff * 0.11;
        } else if (!reducedMotion && !pinnedRef.current) {
          c.yaw += IDLE_YAW_RAD_PER_SEC * dt; // frame-rate independent
        }
      }

      if (bg) ctx.drawImage(bg, 0, 0, width, height2);
      else {
        ctx.fillStyle = '#090e1f';
        ctx.fillRect(0, 0, width, height2);
      }

      const cosY = Math.cos(c.yaw);
      const sinY = Math.sin(c.yaw);
      const cosP = Math.cos(c.pitch);
      const sinP = Math.sin(c.pitch);
      const view = makeView(width, height2, model.maxDisk);

      // Faint reference rings on the ecliptic.
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      for (const ringR of [0.35, 0.72, 1.02]) {
        ctx.beginPath();
        for (let step = 0; step <= 64; step++) {
          const a = (step / 64) * Math.PI * 2;
          projectTrig(Math.cos(a) * ringR, 0, Math.sin(a) * ringR, cosY, sinY, cosP, sinP, view, out);
          if (step === 0) ctx.moveTo(out.sx, out.sy);
          else ctx.lineTo(out.sx, out.sy);
        }
        ctx.stroke();
      }

      for (let i = 0; i < N; i++) {
        projectTrig(model.lx[i], model.ly[i], model.lz[i], cosY, sinY, cosP, sinP, view, out);
        sx[i] = out.sx;
        sy[i] = out.sy;
        sz[i] = out.z;
        pr[i] = model.lr[i] * out.persp;
      }

      const { id: active, nb, edges: litEdges } = lit.current;
      const dim = active >= 0;

      const fd = focusData.current;
      const focusOn = fd.on;

      // Dim background edges, batched by kind and quantised depth alpha. In Focus only emphasized edges are drawn (below).
      for (let k = 0; k < 2; k++) {
        batch[k] = [];
        for (let b = 0; b < BUCKETS; b++) batch[k][b] = new Path2D();
      }
      for (let e = 0; !focusOn && e < E; e++) {
        const a = model.ea[e];
        const b = model.eb[e];
        if (dim && (a === active || b === active)) continue;
        let alpha = Math.max(0.05, Math.min(0.28, (sz[a] + sz[b] + 2.2) * 0.08));
        alpha = dim ? alpha * 0.35 : model.ek[e] === EDGE_PM ? alpha * 0.55 : alpha;
        const bucket = Math.min(BUCKETS - 1, Math.max(0, Math.round((alpha - 0.017) / 0.05)));
        const path = batch[model.ek[e] === EDGE_AU ? 0 : 1][bucket];
        path.moveTo(sx[a], sy[a]);
        path.lineTo(sx[b], sy[b]);
      }
      ctx.lineWidth = 0.7;
      for (let k = 0; k < 2; k++) {
        for (let b = 0; b < BUCKETS; b++) {
          const alpha = (0.017 + b * 0.05).toFixed(3);
          ctx.strokeStyle = k === 0 ? `rgba(167, 139, 250, ${alpha})` : `rgba(125, 211, 252, ${alpha})`;
          ctx.stroke(batch[k][b]);
        }
      }

      // Focus: vouching edges between emphasized nodes (match to the books it recommended).
      if (focusOn && fd.edges.length) {
        ctx.beginPath();
        for (const e of fd.edges) {
          ctx.moveTo(sx[model.ea[e]], sy[model.ea[e]]);
          ctx.lineTo(sx[model.eb[e]], sy[model.eb[e]]);
        }
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.42)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Highlighted edges.
      for (const e of litEdges) {
        const a = model.ea[e];
        const b = model.eb[e];
        const kind = model.ek[e];
        ctx.beginPath();
        ctx.moveTo(sx[a], sy[a]);
        ctx.lineTo(sx[b], sy[b]);
        ctx.strokeStyle = kind === EDGE_AU ? 'rgba(196, 181, 253, 0.82)' : kind === EDGE_PM ? 'rgba(125, 211, 252, 0.45)' : 'rgba(250, 204, 21, 0.88)';
        ctx.lineWidth = kind === EDGE_PM ? 1.1 : 1.75;
        ctx.stroke();
      }

      // Back to front.
      order.sort((u, v) => sz[u] - sz[v]);

      const hover = hoverRef.current;
      for (let o = 0; o < N; o++) {
        const i = order[o];
        const isActive = i === active;
        const isNb = dim && nb[i] === 1;
        const depthFade = Math.max(0.32, Math.min(1, (sz[i] + 1.35) / 2.2));
        const isEmph = focusOn && fd.emph[i] === 1;
        // Focus dims everything outside the emphasized set to the same alpha the pinned neighbourhood uses for non-neighbours.
        const alpha = dim ? (isActive ? 1 : isNb ? 0.95 : isEmph ? 0.8 : depthFade * 0.22) : focusOn ? (isEmph ? 1 : depthFade * 0.22) : depthFade;
        const r = pr[i];

        if (isActive) {
          const glowR = r * 4.2;
          const glow = ctx.createRadialGradient(sx[i], sy[i], 0, sx[i], sy[i], glowR);
          glow.addColorStop(0, 'rgba(250, 204, 21, 0.72)');
          glow.addColorStop(1, 'rgba(250, 204, 21, 0)');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(sx[i], sy[i], glowR, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.globalAlpha = alpha;
        ctx.fillStyle = isActive ? '#fef08a' : model.color[i];
        ctx.beginPath();
        ctx.arc(sx[i], sy[i], isActive ? r * 1.45 : r, 0, Math.PI * 2);
        ctx.fill();
        if (isActive) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Role marker: shape-coded (circle + check / diamond / square). Ambient: reduced opacity, no dimming.
        const roleCode = fd.role[i];
        if (roleCode && (!focusOn || isEmph)) {
          ctx.globalAlpha = Math.min(1, (focusOn ? 0.9 + 0.1 * markerPulse(ts, reducedMotion) : AMBIENT_MARKER_ALPHA) * Math.max(0.35, alpha));
          drawMarker(ctx, CODE_ROLE[roleCode], sx[i], sy[i], r);
          ctx.globalAlpha = 1;
        }

        // Canvas hover: a soft translucent ring and a slight brighten. No selection, no rotation change.
        if (i === hover && !isActive) {
          ctx.save();
          ctx.globalAlpha = 0.85;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(sx[i], sy[i], r + 4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 0.55;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(sx[i], sy[i], r * 1.15, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      if (hover >= 0 && hover !== active) {
        ctx.save();
        ctx.font = '500 9px system-ui, -apple-system, sans-serif';
        ctx.textBaseline = 'middle';
        const text = truncate(nodes[hover].name, 30);
        const tw = ctx.measureText(text).width;
        const lx = Math.max(6, Math.min(width - tw - 12, sx[hover] + pr[hover] + 8));
        const ly = Math.max(10, Math.min(height2 - 10, sy[hover] - pr[hover] - 8));
        ctx.fillStyle = 'rgba(15, 23, 42, 0.6)';
        ctx.fillRect(lx - 3, ly - 7, tw + 6, 14);
        ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
        ctx.fillText(text, lx, ly);
        ctx.restore();
      }

      // Crisp labels only for the active node and up to five of its nearest neighbours.
      if (active >= 0) {
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        ctx.textBaseline = 'middle';
        const labels: { i: number; primary: boolean }[] = [{ i: active, primary: true }];
        for (let o = N - 1; o >= 0 && labels.length < 6; o--) {
          const i = order[o];
          if (i !== active && nb[i] === 1) labels.push({ i, primary: false });
        }
        for (const { i, primary } of labels) {
          const text = truncate(nodes[i].name, 34);
          const tw = ctx.measureText(text).width;
          const lx = Math.max(8, Math.min(width - tw - 16, sx[i] + pr[i] + 7));
          const ly = Math.max(14, Math.min(height2 - 14, sy[i]));
          ctx.fillStyle = primary ? 'rgba(15, 23, 42, 0.92)' : 'rgba(15, 23, 42, 0.72)';
          ctx.fillRect(lx - 4, ly - 9, tw + 8, 18);
          if (primary) {
            ctx.strokeStyle = 'rgba(250, 204, 21, 0.75)';
            ctx.lineWidth = 1;
            ctx.strokeRect(lx - 4, ly - 9, tw + 8, 18);
          }
          ctx.fillStyle = primary ? '#fef08a' : '#e2e8f0';
          ctx.fillText(text, lx, ly);
        }
      }

      rafId = requestAnimationFrame(render);
    };
    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      hitRef.current = null;
    };
  }, [visible, model, nodes]);

  const hitTest = useCallback((clientX: number, clientY: number, pointerType?: string): number => {
    const canvas = canvasRef.current;
    const h = hitRef.current;
    if (!canvas || !h) return -1;
    const rect = canvas.getBoundingClientRect();
    const { id, nb } = lit.current;
    const fd = focusData.current;
    return pickNode({ x: clientX - rect.left, y: clientY - rect.top, sx: h.sx, sy: h.sy, sz: h.sz, pr: h.pr, active: id, nb, focus: fd.on ? fd.emph : undefined, pointerType });
  }, []);

  const onPointerDown = useCallback((e: PointerEvent<HTMLCanvasElement>) => {
    const c = cam.current;
    c.dragging = true;
    c.lastX = e.clientX;
    c.lastY = e.clientY;
    c.downX = e.clientX;
    c.downY = e.clientY;
    c.moved = false;
    // Pressing hands control to the user; idle drift then stays off while a node is pinned (see render).
    c.targetYaw = null;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }, []);

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLCanvasElement>) => {
      const c = cam.current;
      if (c.dragging) {
        const dx = e.clientX - c.lastX;
        const dy = e.clientY - c.lastY;
        const slop = TAP_SLOP_PX[pointerKind(e.pointerType)];
        if (Math.abs(e.clientX - c.downX) > slop || Math.abs(e.clientY - c.downY) > slop) c.moved = true;
        c.yaw += dx * 0.007;
        c.pitch = clampPitch(c.pitch + dy * 0.006); // dragging down raises the camera toward the pole
        c.lastX = e.clientX;
        c.lastY = e.clientY;
      } else if (e.pointerType !== 'touch') {
        const hit = hitTest(e.clientX, e.clientY, e.pointerType);
        hoverRef.current = hit;
        e.currentTarget.style.cursor = hit >= 0 ? 'pointer' : 'grab';
      }
    },
    [hitTest],
  );

  const onPointerUp = useCallback(
    (e: PointerEvent<HTMLCanvasElement>) => {
      const c = cam.current;
      const wasClick = !c.moved;
      c.dragging = false;
      if (wasClick) {
        const hit = hitTest(e.clientX, e.clientY, e.pointerType);
        onCanvasClick(hit >= 0 ? nodes[hit].id : null);
      }
    },
    [hitTest, nodes, onCanvasClick],
  );

  const onPointerCancel = useCallback(() => {
    cam.current.dragging = false;
    cam.current.moved = false;
  }, []);

  const onPointerLeave = useCallback(() => {
    cam.current.dragging = false;
    hoverRef.current = -1;
  }, []);

  return (
    <div
      ref={containerRef}
      data-testid="galaxy-container"
      style={{
        position: 'relative',
        width: '100%',
        height,
        display: visible ? 'block' : 'none',
        overflow: 'hidden',
        userSelect: 'none',
        touchAction: 'none',
        background: '#050711',
      }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        style={{ display: 'block', width: '100%', height: '100%', cursor: 'grab' }}
      />
      {/* Readout upper-left, legend upper-right, in one row so neither can cover the other's button. */}
      <div
        style={{
          position: 'absolute',
          top: 6,
          left: 6,
          right: 6,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 6,
          pointerEvents: 'none',
          color: '#cbd5e1',
        }}
      >
        <div
          data-testid="galaxy-readout"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            ...pillBase,
            minWidth: 0,
            flex: '0 1 auto',
            gap: 5,
            borderRadius: 6,
            padding: showReadout ? '3px 8px 3px 4px' : '1px 5px',
            fontSize: showReadout ? 11 : 9,
            lineHeight: showReadout ? '15px' : '12px',
            overflow: 'hidden',
          }}
        >
          <button
            type="button"
            aria-label={showReadout ? 'Hide selection readout' : 'Show selection readout'}
            aria-pressed={showReadout}
            onClick={() => setShowReadout((v) => !v)}
            style={toggleBtn(showReadout ? 11 : 9)}
          >
            {showReadout ? '×' : 'Info'}
          </button>
          {showReadout && (
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {readout ? (
                <>
                  <strong style={{ color: '#fef08a' }}>{readout.name}</strong>
                  {readout.author ? ` — ${readout.author}` : ''}
                  {' · '}
                  {readout.connections} connection{readout.connections === 1 ? '' : 's'}
                  {readout.pinned ? ' · pinned' : ''}
                </>
              ) : (
                'Hover or tap any card below to spin it to the front · Drag to orbit'
              )}
            </span>
          )}
        </div>
        <div
          data-testid="galaxy-legend"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            ...pillBase,
            background: 'rgba(9, 14, 31, 0.72)',
            border: '1px solid rgba(148, 163, 184, 0.18)',
            flexShrink: 0,
            marginLeft: 'auto',
            gap: 6,
            borderRadius: 5,
            padding: showLegend ? '2px 4px 2px 6px' : '1px 5px',
            fontSize: 9,
            lineHeight: '12px',
            ...(hasRoles && showLegend ? { flexWrap: 'wrap' as const, justifyContent: 'flex-end' as const, maxWidth: '60%', gap: '2px 6px' } : {}),
          }}
        >
          {showLegend &&
            (
              [
                ['Reviewers', NODE_COLORS.reviewer],
                ['Authors', NODE_COLORS.author],
                ['Books', NODE_COLORS.book],
              ] as const
            ).map(([label, color]) => (
              <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span style={{ width: 5, height: 5, borderRadius: '50%', background: color, display: 'inline-block' }} />
                {label}
              </span>
            ))}
          {showLegend && hasRoles && <RoleLegend />}
          <button
            type="button"
            aria-label={showLegend ? 'Hide legend' : 'Show legend'}
            aria-pressed={showLegend}
            onClick={() => setShowLegend((v) => !v)}
            style={toggleBtn(showLegend ? 10 : 9)}
          >
            {showLegend ? '×' : 'Legend'}
          </button>
        </div>
      </div>
    </div>
  );
}

const glyph = { width: 7, height: 7, display: 'inline-block', border: `1.2px solid ${MARKER_COLOR}`, boxSizing: 'border-box' as const };

/** The three shape markers, text-labelled so the role never rests on colour alone. */
function RoleLegend() {
  return (
    <>
      <span data-testid="legend-read" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        <span aria-hidden style={{ ...glyph, borderRadius: '50%' }} />
        <span aria-hidden>✓</span>
        My read
      </span>
      <span data-testid="legend-match" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        <span aria-hidden style={{ ...glyph, width: 6, height: 6, transform: 'rotate(45deg)' }} />
        Taste match
      </span>
      <span data-testid="legend-next" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        <span aria-hidden style={glyph} />
        Next read
      </span>
    </>
  );
}
