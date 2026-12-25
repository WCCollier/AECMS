/**
 * Smoke test of the real VexFlow renderer under jsdom: every carol renders, notes get positions,
 * and the chord symbols that end up in the DOM do not overlap.
 */
import { renderCarol } from '@/components/sing-along/notation';
import { CHORD_MIN_GAP, chordLabelWidth } from '@/components/sing-along/layout';
import { ALL_CAROLS } from '../../../test-support/carols';

// jsdom has no canvas; VexFlow only asks it for text metrics.
beforeAll(() => {
  const fakeContext = { font: '', measureText: () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 8, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }) };
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeContext as never);
});

describe('renderCarol (VexFlow)', () => {
  it.each(ALL_CAROLS)('%s renders systems, note positions, lyrics and well-spaced chords', (_slug, carol) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    for (const width of [360]) {
      const layout = renderCarol(carol, host, { width, languages: carol.defaultLanguages });
      expect(host.querySelectorAll('.sa-system')).toHaveLength(layout.systems.length);
      expect(host.querySelectorAll('svg').length).toBe(layout.systems.length);
      carol.notes.forEach((_n, i) => expect(layout.notePositions.has(i)).toBe(true));
      expect(layout.lyricNodes.some((l) => !l.hyphen)).toBe(true);

      host.querySelectorAll('.sa-system').forEach((system) => {
        const chords = [...system.querySelectorAll<HTMLElement>('.sa-chord')]
          .map((el) => ({ x: parseFloat(el.style.left), w: chordLabelWidth(el.textContent || '') }))
          .sort((a, b) => a.x - b.x);
        for (let i = 1; i < chords.length; i += 1) {
          const gap = chords[i].x - chords[i].w / 2 - (chords[i - 1].x + chords[i - 1].w / 2);
          expect(gap).toBeGreaterThanOrEqual(CHORD_MIN_GAP - 1e-6);
        }
        chords.forEach((c) => expect(c.x - c.w / 2).toBeGreaterThanOrEqual(2 - 1e-6));
      });
    }
  });
});
