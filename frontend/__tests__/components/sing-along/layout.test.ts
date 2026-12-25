import { ALL_CAROLS, loadCarol } from '../../../test-support/carols';
import {
  CHORD_MIN_GAP,
  MAX_SQUEEZE,
  SYSTEM_PAD_X,
  chordAnchors,
  chordLabelWidth,
  endsOnHyphen,
  layoutSystems,
  lyricMaps,
  measureMinWidth,
  measureSlots,
  minClearance,
  packSystems,
  prefixWidth,
  separateLabels,
  splitMeasures,
  type LabelBox,
  type Measure,
} from '@/components/sing-along/layout';
import type { Carol } from '@/components/sing-along/types';

const WIDTHS = [320, 375, 480, 640, 800, 980];
const langSets = (c: Carol) => [c.defaultLanguages, ...c.languages.map((l) => [l.id])];

// ── chord spacing ───────────────────────────────────────────────────────────

describe('separateLabels', () => {
  it('pushes Bm / Em apart that start almost on top of each other', () => {
    const labels: LabelBox[] = [{ x: 100, w: chordLabelWidth('Bm') }, { x: 112, w: chordLabelWidth('Em') }];
    const out = separateLabels(labels, CHORD_MIN_GAP, 2, 400);
    expect(minClearance(labels.map((l, i) => ({ ...l, x: out[i] })))).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-9);
    expect(out[0]).toBeLessThan(out[1]);
  });

  it('leaves well-spaced labels exactly where they are', () => {
    const labels: LabelBox[] = [{ x: 40, w: 30 }, { x: 200, w: 30 }, { x: 360, w: 30 }];
    expect(separateLabels(labels, CHORD_MIN_GAP, 2, 400)).toEqual([40, 200, 360]);
  });

  it('clamps to the right edge and shifts earlier labels left to make room', () => {
    const labels: LabelBox[] = [{ x: 380, w: 30 }, { x: 392, w: 30 }, { x: 398, w: 30 }];
    const out = separateLabels(labels, CHORD_MIN_GAP, 2, 400);
    const boxes = labels.map((l, i) => ({ ...l, x: out[i] }));
    expect(minClearance(boxes)).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-9);
    boxes.forEach((b) => expect(b.x + b.w / 2).toBeLessThanOrEqual(400 + 1e-9));
  });

  it('clamps to the left edge', () => {
    const out = separateLabels([{ x: 0, w: 30 }, { x: 5, w: 30 }], CHORD_MIN_GAP, 2, 400);
    expect(out[0] - 15).toBeGreaterThanOrEqual(2 - 1e-9);
    expect(out[1] - out[0] - 30).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-9);
  });

  it('keeps the caller order for unsorted input', () => {
    const out = separateLabels([{ x: 300, w: 30 }, { x: 100, w: 30 }, { x: 110, w: 30 }], CHORD_MIN_GAP, 2, 400);
    expect(out[1]).toBeLessThan(out[2]);
    expect(out[0]).toBe(300);
  });

  it('never overlaps and never leaves the bounds across 500 random feasible rows', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let run = 0; run < 500; run += 1) {
      const n = 1 + Math.floor(rnd() * 8);
      const labels: LabelBox[] = Array.from({ length: n }, () => ({ x: rnd() * 560 + 20, w: 24 + rnd() * 30 }));
      const need = labels.reduce((s, l) => s + l.w, 0) + CHORD_MIN_GAP * (n - 1);
      if (need > 560) continue;
      const out = separateLabels(labels, CHORD_MIN_GAP, 2, 600);
      const boxes = labels.map((l, i) => ({ w: l.w, x: out[i] }));
      expect(minClearance(boxes)).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-6);
      boxes.forEach((b) => {
        expect(b.x - b.w / 2).toBeGreaterThanOrEqual(2 - 1e-6);
        expect(b.x + b.w / 2).toBeLessThanOrEqual(600 + 1e-6);
      });
    }
  });
});

/** Event-level model of the rendered x of every anchored chord, per system. */
function chordPositions(carol: Carol, width: number, langs: string[]) {
  const { systems, slots, usable, indexOf } = layoutSystems(carol, width, langs);
  const anchors = chordAnchors(carol);
  return systems.map((system, si) => {
    const mins = system.map((m, i) => measureMinWidth(slots[indexOf(m)], i === 0, si === 0 && i === 0));
    const scale = usable / mins.reduce((a, b) => a + b, 0);
    let x = SYSTEM_PAD_X;
    const labels: { x: number; w: number; chord: string }[] = [];
    system.forEach((m, i) => {
      const s = slots[indexOf(m)];
      const mw = Math.max(48, mins[i] * scale);
      let cursor = x + (i === 0 ? prefixWidth(si === 0) : 12) * scale;
      m.events.forEach((e, k) => {
        const chord = e.kind === 'note' && !e.continuation ? anchors.get(e.soundingIndex as number) : undefined;
        if (chord) labels.push({ x: cursor + (s[k] * scale) / 2, w: chordLabelWidth(chord), chord });
        cursor += s[k] * scale;
      });
      x += mw;
    });
    return labels;
  });
}

describe('chord spacing across the six carols', () => {
  it.each(ALL_CAROLS)('%s: slot widths reserve room between consecutive chord symbols', (_slug, carol) => {
    const langs = carol.defaultLanguages;
    const measures = splitMeasures(carol);
    const slots = measureSlots(measures, lyricMaps(carol, langs), langs, chordAnchors(carol));
    const anchors = chordAnchors(carol);
    const flat: { w: number; at: number }[] = [];
    let cursor = 0;
    measures.forEach((m, mi) =>
      m.events.forEach((e, k) => {
        const chord = e.kind === 'note' && !e.continuation ? anchors.get(e.soundingIndex as number) : undefined;
        if (chord) flat.push({ w: chordLabelWidth(chord), at: cursor });
        cursor += slots[mi][k];
      }),
    );
    expect(flat.length).toBeGreaterThan(5);
    for (let i = 1; i < flat.length; i += 1) {
      const distance = flat[i].at - flat[i - 1].at;
      expect(distance).toBeGreaterThanOrEqual((flat[i].w + flat[i - 1].w) / 2 + CHORD_MIN_GAP - 1e-6);
    }
  });

  it.each(ALL_CAROLS)('%s: after separation no two chord symbols touch, at every width and language mix', (_slug, carol) => {
    for (const width of WIDTHS) {
      for (const langs of langSets(carol)) {
        chordPositions(carol, width, langs).forEach((labels) => {
          const out = separateLabels(labels, CHORD_MIN_GAP, 2, width - 2);
          const placed = labels.map((l, i) => ({ x: out[i], w: l.w }));
          expect(minClearance(placed)).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-6);
          placed.forEach((b) => {
            expect(b.x - b.w / 2).toBeGreaterThanOrEqual(2 - 1e-6);
            expect(b.x + b.w / 2).toBeLessThanOrEqual(width - 2 + 1e-6);
          });
        });
      }
    }
  });

  it('o-come-o-come-emmanuel: Bm sits next to Em and the pair stays clear', () => {
    const carol = loadCarol('o-come-o-come-emmanuel');
    const names = carol.chords.map((c) => c.chord);
    expect(names.some((c, i) => (c === 'Bm' && names[i + 1] === 'Em') || (c === 'Em' && names[i + 1] === 'Bm'))).toBe(true);
    for (const width of WIDTHS) {
      chordPositions(carol, width, carol.defaultLanguages).forEach((labels) => {
        const out = separateLabels(labels, CHORD_MIN_GAP, 2, width - 2);
        expect(minClearance(labels.map((l, i) => ({ w: l.w, x: out[i] })))).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-6);
      });
    }
  });

  it('even a worst-case unspaced Bm Em Bm Em row ends up legible', () => {
    const labels = ['Bm', 'Em', 'Bm', 'Em', 'Bm'].map((c, i) => ({ x: 300 + i * 4, w: chordLabelWidth(c) }));
    const out = separateLabels(labels, CHORD_MIN_GAP, 2, 420);
    expect(minClearance(labels.map((l, i) => ({ w: l.w, x: out[i] })))).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-6);
  });
});

// ── system packing / hyphenated words ───────────────────────────────────────

/**
 * The previous algorithm (greedy fill, then one pass moving a measure when a break lands on a hyphen), with a
 * width check added so the comparison is fair: the old code let the receiving system overflow silently.
 */
function legacyHyphenBreaks(carol: Carol, width: number, langs: string[]) {
  const { measures, slots, usable } = layoutSystems(carol, width, langs);
  const systems: Measure[][] = [];
  let index = 0;
  while (index < measures.length) {
    let used = 0;
    let end = index;
    while (end < measures.length) {
      const next = measureMinWidth(slots[end], end === index, systems.length === 0 && end === index);
      if (end > index && used + next > usable) break;
      used += next;
      end += 1;
    }
    if (end === index) end = index + 1;
    if (end === index + 1 && measures[index].pickup && end < measures.length) end += 1;
    systems.push(measures.slice(index, end));
    index = end;
  }
  for (let i = 0; i < systems.length - 1; i += 1) {
    const left = systems[i];
    const right = systems[i + 1];
    if (left.length < 2 || !right.length) continue;
    if (left.length === 2 && left[0].pickup) continue;
    if (endsOnHyphen(left[left.length - 1], carol.lyrics, langs)) {
      const moved = [left[left.length - 1], ...right];
      const used = moved.reduce((sum, m, k) => sum + measureMinWidth(slots[measures.indexOf(m)], k === 0, false), 0);
      if (used <= usable * MAX_SQUEEZE) right.unshift(left.pop() as Measure);
    }
  }
  const final = systems.filter((s) => s.length);
  return final.slice(0, -1).filter((s) => endsOnHyphen(s[s.length - 1], carol.lyrics, langs)).length;
}

const hyphenBreaks = (systems: Measure[][], carol: Carol, langs: string[]) =>
  systems.slice(0, -1).filter((s) => endsOnHyphen(s[s.length - 1], carol.lyrics, langs)).length;

describe('system packing', () => {
  it.each(ALL_CAROLS)('%s: covers every measure once, in order, within the usable width', (_slug, carol) => {
    for (const width of WIDTHS) {
      for (const langs of langSets(carol)) {
        const { systems, measures, slots, usable, indexOf } = layoutSystems(carol, width, langs);
        expect(systems.flat()).toEqual(measures);
        systems.forEach((system, si) => {
          const used = system.reduce((sum, m, i) => sum + measureMinWidth(slots[indexOf(m)], i === 0, si === 0 && i === 0), 0);
          const pickupPair = system.length === 2 && system[0].pickup;
          if (system.length > 1 && !pickupPair) expect(used).toBeLessThanOrEqual(usable * MAX_SQUEEZE + 1e-6);
          if (system.length === 1 && system[0].pickup) expect(measures.length).toBe(1);
        });
      }
    }
  });

  it.each(ALL_CAROLS)('%s: never splits a hyphenated word more often than the old packer did', (_slug, carol) => {
    for (const width of WIDTHS) {
      for (const langs of langSets(carol)) {
        const { systems } = layoutSystems(carol, width, langs);
        expect(hyphenBreaks(systems, carol, langs)).toBeLessThanOrEqual(legacyHyphenBreaks(carol, width, langs));
      }
    }
  });

  it('keeps hyphenated words whole wherever the carols leave room to', () => {
    const cases: [string, number[]][] = [
      ['o-little-town-of-bethlehem', [480, 640, 800, 980]],
      ['we-three-kings', [375, 480, 640, 800, 980]],
      ['silent-night', [640, 800, 980]],
      ['o-holy-night', [980]],
    ];
    for (const [slug, widths] of cases) {
      const carol = loadCarol(slug);
      for (const width of widths) {
        const { systems } = layoutSystems(carol, width, carol.defaultLanguages);
        expect({ slug, width, breaks: hyphenBreaks(systems, carol, carol.defaultLanguages) }).toEqual({ slug, width, breaks: 0 });
      }
    }
  });

  it('is optimal: matches an exhaustive search over every possible set of breaks (silent-night)', () => {
    const carol = loadCarol('silent-night');
    const langs = carol.defaultLanguages;
    for (const width of [480, 640, 800]) {
      const { measures, slots, usable } = layoutSystems(carol, width, langs);
      const flags = measures.map((m) => endsOnHyphen(m, carol.lyrics, langs));
      let best = Infinity;
      for (let mask = 0; mask < 1 << (measures.length - 1); mask += 1) {
        let ok = true;
        let breaks = 0;
        let start = 0;
        for (let i = 0; i < measures.length; i += 1) {
          if (i === measures.length - 1 || mask & (1 << i)) {
            let used = 0;
            for (let k = start; k <= i; k += 1) used += measureMinWidth(slots[k], k === start, start === 0 && k === start);
            if (i > start && used > usable * MAX_SQUEEZE && !(measures[start].pickup && i - start === 1)) ok = false;
            if (i === start && measures[start].pickup) ok = false;
            if (i < measures.length - 1 && flags[i]) breaks += 1;
            start = i + 1;
          }
        }
        if (ok) best = Math.min(best, breaks);
      }
      const { systems } = layoutSystems(carol, width, langs);
      expect(hyphenBreaks(systems, carol, langs)).toBe(best);
    }
  });

  it('does not strand a pickup measure alone on a system', () => {
    const carol = loadCarol('adeste-fideles');
    for (const width of WIDTHS) {
      const { systems } = layoutSystems(carol, width, carol.defaultLanguages);
      expect(systems[0].length).toBeGreaterThan(1);
    }
  });

  it('packs an empty piece to nothing and a single over-wide measure to one system', () => {
    expect(packSystems({ measures: [], slots: [], usable: 300, hyphenBreakAfter: [] })).toEqual([]);
    const m: Measure = { startBeat: 0, endBeat: 4, events: [], pickup: false };
    expect(packSystems({ measures: [m], slots: [[900]], usable: 300, hyphenBreakAfter: [false] })).toEqual([[m]]);
  });

  it('endsOnHyphen follows the last sounding note, ignoring continuation events', () => {
    const carol = loadCarol('o-come-o-come-emmanuel');
    const measures = splitMeasures(carol);
    expect(measures.some((m) => endsOnHyphen(m, carol.lyrics, carol.defaultLanguages))).toBe(true);
    expect(measures.some((m) => !endsOnHyphen(m, carol.lyrics, carol.defaultLanguages))).toBe(true);
  });
});
