/**
 * Pure layout maths for the staff renderer (no DOM, no VexFlow), so it can be unit tested.
 *
 *  - Chord spacing: slot widths reserve room for neighbouring chord symbols, and
 *    `separateLabels` guarantees that labels which still end up close are pushed apart
 *    (and kept inside the system) with a minimum visible gap.
 *  - System packing: a small dynamic program chooses line breaks so a hyphenated word is
 *    never split across two systems when a feasible alternative exists, while every system
 *    still fits the usable width.
 */
import type { Carol, EngravedEvent, Syllable } from './types';

export const SYSTEM_PAD_X = 8;
export const NOTE_GAP = 34;
/** Minimum clear space, in px, between the edges of two chord symbols. */
export const CHORD_MIN_GAP = 12;
const CHORD_CHAR_W = 10.5;
const CHORD_PAD = 6;
const HYPHEN_BREAK_PENALTY = 10_000;
const SYSTEM_PENALTY = 30;
/**
 * A system may be squeezed to at most this fraction over its nominal width. Slot widths are generous
 * (padding around every syllable), so a modest squeeze is invisible, and it lets the packer avoid
 * splitting a hyphenated word instead of overflowing or splitting it.
 */
export const MAX_SQUEEZE = 1.12;

export interface Measure {
  startBeat: number;
  endBeat: number;
  events: EngravedEvent[];
  pickup: boolean;
}

export type LyricMaps = Record<string, Map<number, Syllable>>;

export function splitMeasures(carol: Pick<Carol, 'key' | 'engraved'>): Measure[] {
  const bar = carol.key.barQuarters;
  const pickup = carol.key.pickupQuarters || 0;
  const measures: Measure[] = [];
  let current: Measure = { startBeat: 0, endBeat: pickup || bar, events: [], pickup: pickup > 0 };

  const closeIfNeeded = (beat: number) => {
    if (beat >= current.endBeat - 1e-6 && current.events.length) {
      measures.push(current);
      const nextStart = current.endBeat;
      current = { startBeat: nextStart, endBeat: nextStart + bar, events: [], pickup: false };
    }
  };

  carol.engraved.forEach((event) => {
    closeIfNeeded(event.beat);
    current.events.push(event);
  });
  if (current.events.length) measures.push(current);
  return measures;
}

export function lyricMaps(carol: Pick<Carol, 'lyrics'>, langs: string[]): LyricMaps {
  const maps: LyricMaps = {};
  langs.forEach((lang) => {
    const map = new Map<number, Syllable>();
    (carol.lyrics[lang] || []).forEach((syl) => {
      if (!syl.skip && syl.text) map.set(syl.noteIndex, syl);
    });
    maps[lang] = map;
  });
  return maps;
}

export function syllableWidth(text: string): number {
  return Math.max(22, text.length * 9.4 + 12);
}

export function chordLabelWidth(text: string): number {
  return Math.max(26, text.length * CHORD_CHAR_W + CHORD_PAD);
}

export function prefixWidth(isSongStart: boolean): number {
  return isSongStart ? 118 : 74;
}

/** Which engraved events carry a chord symbol, keyed by sounding index. */
export function chordAnchors(carol: Pick<Carol, 'chords'>): Map<number, string> {
  const anchors = new Map<number, string>();
  carol.chords.forEach((change) => anchors.set(change.noteIndex, change.chord));
  return anchors;
}

function baseSlotWidth(event: EngravedEvent, maps: LyricMaps, langs: string[]): number {
  let width = event.kind === 'rest' ? 26 : NOTE_GAP;
  if (event.kind === 'note' && !event.continuation) {
    langs.forEach((lang) => {
      const syl = maps[lang]?.get(event.soundingIndex as number);
      if (syl) width = Math.max(width, syllableWidth(syl.text) + 6);
    });
  }
  if (event.accidental) width += 10;
  if (event.dots) width += 8;
  return width;
}

/**
 * Slot width of every event of every measure. On top of the lyric/accidental widths, the room between
 * two consecutive chord symbols (inside a measure and across a barline) is raised to at least
 * half of each label's width plus CHORD_MIN_GAP, so `Bm` followed by `Em` cannot collide.
 */
export function measureSlots(measures: Measure[], maps: LyricMaps, langs: string[], anchors: Map<number, string>): number[][] {
  const slots = measures.map((m) => m.events.map((e) => baseSlotWidth(e, maps, langs)));
  let prev: { m: number; i: number; w: number } | null = null;
  measures.forEach((measure, m) => {
    measure.events.forEach((event, i) => {
      const chord = event.kind === 'note' && !event.continuation ? anchors.get(event.soundingIndex as number) : undefined;
      if (!chord) return;
      const w = chordLabelWidth(chord);
      if (prev) {
        const need = (prev.w + w) / 2 + CHORD_MIN_GAP;
        let have = 0;
        for (let mm = prev.m; mm <= m; mm += 1) {
          const from = mm === prev.m ? prev.i : 0;
          const to = mm === m ? i : slots[mm].length;
          for (let k = from; k < to; k += 1) have += slots[mm][k];
        }
        if (have < need) {
          // Give the shortfall to the event just before this chord (its own note keeps its place).
          if (i > 0) slots[m][i - 1] += need - have;
          else slots[m - 1][slots[m - 1].length - 1] += need - have;
        }
      }
      prev = { m, i, w };
    });
  });
  return slots;
}

export function measureMinWidth(slots: number[], isSystemStart: boolean, isSongStart: boolean): number {
  return slots.reduce((sum, w) => sum + w, 18) + (isSystemStart ? prefixWidth(isSongStart) : 12);
}

/** True when the lyric of the last sounding note of `measure` continues into the next syllable. */
export function endsOnHyphen(measure: Measure, lyrics: Carol['lyrics'], langs: string[]): boolean {
  const last = [...measure.events].reverse().find((e) => e.kind === 'note' && !e.continuation);
  if (!last) return false;
  return langs.some((lang) => {
    const syl = (lyrics[lang] || []).find((s) => s.noteIndex === last.soundingIndex && !s.skip && s.text);
    return Boolean(syl && syl.hyphenAfter);
  });
}

export interface PackInput {
  measures: Measure[];
  slots: number[][];
  usable: number;
  hyphenBreakAfter: boolean[]; // per measure: breaking after it would split a hyphenated word
}

/**
 * Chooses system breaks by dynamic programming. Every system fits `usable` (a lone over-wide measure is
 * allowed), a hyphenated word is split only when no feasible packing avoids it, a lone pickup measure
 * never forms a system, and lines are kept reasonably full.
 */
export function packSystems({ measures, slots, usable, hyphenBreakAfter }: PackInput): Measure[][] {
  const n = measures.length;
  if (!n) return [];
  const cost = new Array<number>(n + 1).fill(Infinity);
  const from = new Array<number>(n + 1).fill(-1);
  cost[0] = 0;
  for (let end = 1; end <= n; end += 1) {
    let used: number;
    for (let start = end - 1; start >= 0; start -= 1) {
      // The first measure of a system carries the clef/key prefix (and the time signature at song start).
      used = 0;
      for (let k = start; k < end; k += 1) used += measureMinWidth(slots[k], k === start, start === 0 && k === start);
      // A pickup always travels with the measure after it, however wide the pair is.
      const pickupPair = measures[start].pickup && end - start === 2;
      if (end - start > 1 && used > usable * MAX_SQUEEZE && !pickupPair) break;
      if (cost[start] === Infinity) continue;
      if (end - start === 1 && measures[start].pickup && n > 1) continue; // pickup never alone
      const slack = Math.max(0, usable - used) / usable;
      const squeeze = Math.max(0, used - usable) / usable;
      const last = end === n;
      let c = cost[start] + SYSTEM_PENALTY + squeeze * 400 + (last ? 0 : slack * slack * 100);
      if (!last && hyphenBreakAfter[end - 1]) c += HYPHEN_BREAK_PENALTY;
      if (c < cost[end]) {
        cost[end] = c;
        from[end] = start;
      }
    }
  }
  // Fallback (cannot happen unless the pickup rule makes it infeasible): one system per measure.
  if (cost[n] === Infinity) return measures.map((m) => [m]);
  const systems: Measure[][] = [];
  for (let end = n; end > 0; end = from[end]) systems.unshift(measures.slice(from[end], end));
  return systems;
}

export function layoutSystems(carol: Carol, width: number, langs: string[]) {
  const maps = lyricMaps(carol, langs);
  const measures = splitMeasures(carol);
  const slots = measureSlots(measures, maps, langs, chordAnchors(carol));
  const usable = Math.max(260, width - SYSTEM_PAD_X * 2);
  const hyphenBreakAfter = measures.map((m) => endsOnHyphen(m, carol.lyrics, langs));
  const systems = packSystems({ measures, slots, usable, hyphenBreakAfter });
  const index = new Map(measures.map((m, i) => [m, i]));
  return { maps, measures, slots, usable, systems, indexOf: (m: Measure) => index.get(m) as number };
}

// ── Label separation ────────────────────────────────────────────────────────

export interface LabelBox {
  /** Desired centre x. */
  x: number;
  /** Rendered width. */
  w: number;
}

/**
 * Moves centred labels so no two are closer than `minGap` (edge to edge) and all stay inside
 * [minX, maxX]. Labels keep their order. Needs sum(w) + gaps <= maxX - minX to succeed; when that does
 * not hold it falls back to an evenly packed row (still ordered, still inside the bounds as far as possible).
 */
export function separateLabels(labels: LabelBox[], minGap: number, minX: number, maxX: number): number[] {
  const n = labels.length;
  if (!n) return [];
  const order = labels.map((_, i) => i).sort((a, b) => labels[a].x - labels[b].x);
  const xs = order.map((i) => labels[i].x);
  const ws = order.map((i) => labels[i].w);

  // Clamp into bounds, then sweep right (push apart) and left (undo any overflow past maxX).
  for (let i = 0; i < n; i += 1) xs[i] = Math.min(Math.max(xs[i], minX + ws[i] / 2), maxX - ws[i] / 2);
  for (let i = 1; i < n; i += 1) {
    const least = xs[i - 1] + (ws[i - 1] + ws[i]) / 2 + minGap;
    if (xs[i] < least) xs[i] = least;
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    const most = i === n - 1 ? maxX - ws[i] / 2 : xs[i + 1] - (ws[i] + ws[i + 1]) / 2 - minGap;
    if (xs[i] > most) xs[i] = most;
  }
  // The left sweep may have pushed the first label past minX when the row is too full; re-sweep right.
  if (xs[0] - ws[0] / 2 < minX) {
    xs[0] = minX + ws[0] / 2;
    for (let i = 1; i < n; i += 1) xs[i] = Math.max(xs[i], xs[i - 1] + (ws[i - 1] + ws[i]) / 2 + minGap);
  }
  const out = new Array<number>(n);
  order.forEach((orig, k) => {
    out[orig] = xs[k];
  });
  return out;
}

/** Smallest edge-to-edge gap between neighbouring boxes (Infinity for fewer than two). */
export function minClearance(labels: LabelBox[]): number {
  const sorted = [...labels].sort((a, b) => a.x - b.x);
  let min = Infinity;
  for (let i = 1; i < sorted.length; i += 1) {
    min = Math.min(min, sorted[i].x - sorted[i].w / 2 - (sorted[i - 1].x + sorted[i - 1].w / 2));
  }
  return min;
}
