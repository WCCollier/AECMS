import type { FocusRole } from './readingList/focusSets';

/**
 * Role markers around a node (PRD 17, 10.2). Shape carries the role, never colour alone:
 * My Read = circle ring with a small check, Taste Match = diamond ring, Next Read = square ring.
 */
export type MarkerShape = 'circle-check' | 'diamond' | 'square';

export const MARKER_SHAPE: Record<FocusRole, MarkerShape> = { read: 'circle-check', match: 'diamond', next: 'square' };
export const MARKER_COLOR = '#e2e8f0';
/** Opacity of Ambient markers (no dimming of the nodes themselves). */
export const AMBIENT_MARKER_ALPHA = 0.55;

/** Ring radius: max(nodeRadius + 6, 9) CSS px. */
export const markerRadius = (nodeRadius: number) => Math.max(nodeRadius + 6, 9);

/** Markers pulse gently only when the user has not asked for reduced motion. */
export const markersAnimate = (reducedMotion: boolean) => !reducedMotion;

/** 0 when static; otherwise a slow 0..1 pulse used to lift the ring opacity a little. */
export function markerPulse(ts: number, reducedMotion: boolean): number {
  return markersAnimate(reducedMotion) ? 0.5 + 0.5 * Math.sin(ts / 700) : 0;
}

type Ctx = Pick<CanvasRenderingContext2D, 'beginPath' | 'arc' | 'moveTo' | 'lineTo' | 'closePath' | 'stroke' | 'lineWidth' | 'strokeStyle' | 'lineJoin' | 'lineCap'>;

/** Draws one marker. The caller sets `globalAlpha`; this sets only stroke style. */
export function drawMarker(ctx: Ctx, role: FocusRole, x: number, y: number, nodeRadius: number): MarkerShape {
  const R = markerRadius(nodeRadius);
  const shape = MARKER_SHAPE[role];
  ctx.strokeStyle = MARKER_COLOR;
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (shape === 'diamond') {
    ctx.moveTo(x, y - R);
    ctx.lineTo(x + R, y);
    ctx.lineTo(x, y + R);
    ctx.lineTo(x - R, y);
    ctx.closePath();
    ctx.stroke();
  } else if (shape === 'square') {
    ctx.moveTo(x - R, y - R);
    ctx.lineTo(x + R, y - R);
    ctx.lineTo(x + R, y + R);
    ctx.lineTo(x - R, y + R);
    ctx.closePath();
    ctx.stroke();
  } else {
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.stroke();
    // The check sits on the ring's upper right, outside the dot, so the dot's own colour stays readable.
    const cx = x + R * 0.78;
    const cy = y - R * 0.78;
    const k = Math.max(2.5, R * 0.3);
    ctx.beginPath();
    ctx.moveTo(cx - k, cy);
    ctx.lineTo(cx - k * 0.3, cy + k * 0.7);
    ctx.lineTo(cx + k, cy - k * 0.7);
    ctx.stroke();
  }
  return shape;
}
