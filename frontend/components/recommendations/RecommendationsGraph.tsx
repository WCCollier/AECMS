'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { quadtree } from 'd3-quadtree';
import { createLayout, LAYOUT_H, LAYOUT_TICKS, LAYOUT_W, type GraphLayout, type LayoutNode } from '@/lib/recommendationsLayout';
import { EDGE_LABEL, safeHttpsUrl, type RecEdge, type RecNode } from '@/lib/recommendations';
import { SourceLinks } from './SourceLinks';

interface Props {
  nodes: RecNode[];
  edges: RecEdge[];
  /** Set from the catalogue when an entry is hovered or focused. */
  highlightId?: string | null;
}

const COLORS: Record<RecNode['type'], string> = { reviewer: '#60a5fa', author: '#f59e0b', book: '#a78bfa' };
const RADIUS: Record<RecNode['type'], number> = { reviewer: 7, author: 6, book: 4.5 };

function edgeStyle(t: RecEdge['edge_type']): { alpha: number; width: number; dash: number[] } {
  switch (t) {
    case 'passing-mention': return { alpha: 0.12, width: 0.8, dash: [] };
    case 'authorship': return { alpha: 0.4, width: 1, dash: [4, 3] };
    case 'blurb': return { alpha: 0.35, width: 1.2, dash: [] };
    default: return { alpha: 0.5, width: 1.6, dash: [] }; // full-review, explicit-recommendation
  }
}

export default function RecommendationsGraph({ nodes, edges, highlightId = null }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layoutRef = useRef<GraphLayout | null>(null);
  const sizeRef = useRef({ w: LAYOUT_W, h: LAYOUT_H, dpr: 1 });
  const activeRef = useRef<string | null>(null);
  const drawRef = useRef<() => void>(() => undefined);
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  const active = hover ?? selected ?? highlightId;
  activeRef.current = active;

  const neighbours = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!m.has(e.from)) m.set(e.from, new Set());
      if (!m.has(e.to)) m.set(e.to, new Set());
      m.get(e.from)!.add(e.to);
      m.get(e.to)!.add(e.from);
    }
    return m;
  }, [edges]);
  const neighboursRef = useRef(neighbours);
  neighboursRef.current = neighbours;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const layout = layoutRef.current;
    if (!canvas || !layout) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { w, h, dpr } = sizeRef.current;
    const scale = Math.min(w / LAYOUT_W, h / LAYOUT_H);
    const ox = (w - LAYOUT_W * scale) / 2;
    const oy = (h - LAYOUT_H * scale) / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    const a = activeRef.current;
    const near = a ? neighboursRef.current.get(a) : undefined;
    for (const l of layout.links) {
      const s = edgeStyle(l.edge.edge_type);
      const connected = a && (l.source.id === a || l.target.id === a);
      ctx.globalAlpha = a ? (connected ? 0.95 : s.alpha * 0.35) : s.alpha;
      ctx.lineWidth = connected ? s.width + 1 : s.width;
      ctx.strokeStyle = connected ? '#fbbf24' : '#94a3b8';
      ctx.setLineDash(s.dash);
      ctx.beginPath();
      ctx.moveTo(l.source.x, l.source.y);
      ctx.lineTo(l.target.x, l.target.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const n of layout.nodes) {
      const lit = !a || n.id === a || near?.has(n.id);
      ctx.globalAlpha = lit ? 1 : 0.25;
      ctx.fillStyle = COLORS[n.type];
      ctx.beginPath();
      ctx.arc(n.x, n.y, RADIUS[n.type] + (n.id === a ? 2 : 0), 0, Math.PI * 2);
      ctx.fill();
      if (n.id === a || (n.type !== 'book' && lit && (n.hop === 0 || a))) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '11px sans-serif';
        ctx.fillText(n.name, n.x + 9, n.y + 4);
      }
    }
    ctx.globalAlpha = 1;
  }, []);
  drawRef.current = draw;

  // Layout + animation loop
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const layout = createLayout(nodes, edges);
    layoutRef.current = layout;
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let ticks = 0;
    let raf = 0;
    let inView = true;

    const resize = () => {
      const w = wrap.clientWidth || LAYOUT_W;
      const h = w < 640 ? 320 : Math.round(Math.min(560, w * 0.64));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { w, h, dpr };
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      drawRef.current();
    };

    const frame = () => {
      raf = 0;
      if (ticks < LAYOUT_TICKS) {
        const batch = Math.min(3, LAYOUT_TICKS - ticks);
        layout.sim.tick(batch);
        ticks += batch;
        drawRef.current();
      }
      schedule();
    };
    const schedule = () => {
      if (raf || reduced || ticks >= LAYOUT_TICKS || !inView || document.hidden) return;
      raf = requestAnimationFrame(frame);
    };

    if (reduced) {
      layout.sim.tick(LAYOUT_TICKS);
      ticks = LAYOUT_TICKS;
    }
    resize();
    schedule();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(wrap);
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          inView = entries[entries.length - 1]?.isIntersecting ?? true;
          if (inView) schedule();
          else if (raf) { cancelAnimationFrame(raf); raf = 0; }
        })
      : null;
    io?.observe(wrap);
    const onVisibility = () => {
      if (document.hidden) { if (raf) { cancelAnimationFrame(raf); raf = 0; } }
      else schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      layout.sim.stop();
    };
  }, [nodes, edges]);

  useEffect(() => { draw(); }, [active, draw]);

  const pick = useCallback((clientX: number, clientY: number): string | null => {
    const canvas = canvasRef.current;
    const layout = layoutRef.current;
    if (!canvas || !layout) return null;
    const rect = canvas.getBoundingClientRect();
    const { w, h } = sizeRef.current;
    const scale = Math.min(w / LAYOUT_W, h / LAYOUT_H);
    const x = (clientX - rect.left - (w - LAYOUT_W * scale) / 2) / scale;
    const y = (clientY - rect.top - (h - LAYOUT_H * scale) / 2) / scale;
    const tree = quadtree<LayoutNode>().x((n) => n.x).y((n) => n.y).addAll(layout.nodes);
    return tree.find(x, y, 14 / Math.max(scale, 0.3))?.id ?? null;
  }, []);

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const detail = selected ? byId.get(selected) : undefined;
  const detailEdges = selected ? edges.filter((e) => e.from === selected || e.to === selected) : [];
  const detailUrl = safeHttpsUrl(detail?.url);

  return (
    <div>
      <div ref={wrapRef} className="w-full overflow-hidden rounded-xl border border-border bg-surface">
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="block touch-manipulation"
          onPointerMove={(e) => { if (e.pointerType === 'mouse') setHover(pick(e.clientX, e.clientY)); }}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => setSelected(pick(e.clientX, e.clientY))}
        />
      </div>
      <p className="mt-2 text-xs text-text-muted">
        Interactive graph of {nodes.length} nodes and {edges.length} edges. Tap or hover a node to inspect it; the full list below has the same information as text.
      </p>
      <div aria-live="polite">
        {detail && (
          <div className="mt-3 rounded-xl border border-border bg-surface p-4 text-sm">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-semibold">
                {detailUrl ? <a href={detailUrl} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-accent hover:underline">{detail.name}</a> : detail.name}
                <span className="ml-2 text-xs font-normal text-text-muted">{detail.type}</span>
              </h3>
              <button type="button" onClick={() => setSelected(null)} className="text-xs text-text-muted hover:text-accent">Close</button>
            </div>
            {detail.public_note && <p className="mt-1">{detail.public_note}</p>}
            <ul className="mt-2 space-y-1">
              {detailEdges.map((e) => {
                const other = byId.get(e.from === detail.id ? e.to : e.from);
                return (
                  <li key={e.id}>
                    {e.from === detail.id ? `${EDGE_LABEL[e.relation]} ${other?.name ?? ''}` : `${other?.name ?? ''} ${EDGE_LABEL[e.relation]} this`}{' '}
                    <SourceLinks edge={e} />
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
