import { AMBIENT_MARKER_ALPHA, MARKER_SHAPE, drawMarker, markerPulse, markerRadius, markersAnimate } from '@/lib/recommendationsMarkers';
import type { FocusRole } from '@/lib/readingList/focusSets';

/** A recording canvas context: the sequence of path calls is the marker's geometry. */
function record(role: FocusRole, nodeRadius = 4) {
  const calls: { op: string; args: number[] }[] = [];
  const ctx: any = {
    lineWidth: 0, strokeStyle: '', lineJoin: '', lineCap: '',
    beginPath: () => calls.push({ op: 'beginPath', args: [] }),
    arc: (...a: number[]) => calls.push({ op: 'arc', args: a }),
    moveTo: (...a: number[]) => calls.push({ op: 'moveTo', args: a }),
    lineTo: (...a: number[]) => calls.push({ op: 'lineTo', args: a }),
    closePath: () => calls.push({ op: 'closePath', args: [] }),
    stroke: () => calls.push({ op: 'stroke', args: [] }),
  };
  const shape = drawMarker(ctx, role, 100, 50, nodeRadius);
  return { calls, shape, ops: calls.map((c) => c.op).join(',') };
}

describe('marker geometry', () => {
  it('maps each role to its own shape', () => {
    expect(MARKER_SHAPE).toEqual({ read: 'circle-check', match: 'diamond', next: 'square' });
    expect(new Set(Object.values(MARKER_SHAPE)).size).toBe(3);
  });

  it('ring radius is max(nodeRadius + 6, 9)', () => {
    expect(markerRadius(2)).toBe(9);
    expect(markerRadius(3)).toBe(9);
    expect(markerRadius(4)).toBe(10);
    expect(markerRadius(8)).toBe(14);
  });

  it('My Read: a circle ring at the ring radius plus a check polyline', () => {
    const { calls, shape, ops } = record('read', 4);
    expect(shape).toBe('circle-check');
    const arc = calls.find((c) => c.op === 'arc')!;
    expect(arc.args).toEqual([100, 50, 10, 0, Math.PI * 2]);
    expect(ops).toBe('beginPath,arc,stroke,beginPath,moveTo,lineTo,lineTo,stroke'); // ring, then a 3-point check
  });

  it('Taste Match: a closed four-point diamond whose points sit on the axes', () => {
    const { calls, shape, ops } = record('match', 4);
    expect(shape).toBe('diamond');
    expect(ops).toBe('beginPath,moveTo,lineTo,lineTo,lineTo,closePath,stroke');
    expect(calls.filter((c) => c.op === 'moveTo' || c.op === 'lineTo').map((c) => c.args)).toEqual([[100, 40], [110, 50], [100, 60], [90, 50]]);
  });

  it('Next Read: a closed axis-aligned square', () => {
    const { calls, shape, ops } = record('next', 4);
    expect(shape).toBe('square');
    expect(ops).toBe('beginPath,moveTo,lineTo,lineTo,lineTo,closePath,stroke');
    expect(calls.filter((c) => c.op === 'moveTo' || c.op === 'lineTo').map((c) => c.args)).toEqual([[90, 40], [110, 40], [110, 60], [90, 60]]);
  });

  it('the three roles never share a geometry', () => {
    const sigs = (['read', 'match', 'next'] as FocusRole[]).map((r) => JSON.stringify(record(r).calls));
    expect(new Set(sigs).size).toBe(3);
  });

  it('draws with a fixed light stroke, independent of the node colour', () => {
    const calls: unknown[] = [];
    const ctx: any = { beginPath() {}, arc() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, set strokeStyle(v: string) { calls.push(v); }, lineWidth: 0, lineJoin: '', lineCap: '' };
    drawMarker(ctx, 'next', 0, 0, 3);
    expect(calls).toEqual(['#e2e8f0']);
  });
});

describe('marker animation under prefers-reduced-motion', () => {
  it('is off when reduced motion is requested, on otherwise', () => {
    expect(markersAnimate(true)).toBe(false);
    expect(markersAnimate(false)).toBe(true);
  });

  it('the pulse is a constant 0 when reduced and varies over time otherwise', () => {
    const times = [0, 500, 1100, 2000, 3500];
    expect(times.map((t) => markerPulse(t, true))).toEqual([0, 0, 0, 0, 0]);
    const moving = times.map((t) => markerPulse(t, false));
    expect(new Set(moving).size).toBeGreaterThan(1);
    for (const v of moving) expect(v >= 0 && v <= 1).toBe(true);
  });

  it('Ambient markers are at reduced opacity', () => {
    expect(AMBIENT_MARKER_ALPHA).toBeLessThan(1);
    expect(AMBIENT_MARKER_ALPHA).toBeGreaterThan(0);
  });
});
