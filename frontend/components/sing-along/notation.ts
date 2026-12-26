/** VexFlow staff renderer: notes, ties/slurs, chord symbols, bilingual lyrics, and note positions for the ball. */
import { Accidental, Articulation, Beam, Curve, Formatter, Renderer, Stave, StaveNote, StaveTie, Voice } from 'vexflow';
import type { Carol, EngravedEvent } from './types';
import {
  CHORD_MIN_GAP,
  SYSTEM_PAD_X,
  chordLabelWidth,
  layoutSystems,
  measureMinWidth,
  prefixWidth,
  separateLabels,
  type Measure,
} from './layout';

const STAVE_Y = 40;
const INK = '#1c1713';

export interface NotePosition {
  x: number;
  y: number;
  top: number;
  systemIndex: number;
  systemEl: HTMLElement;
  beat: number;
}

export interface LyricNode {
  lang: string;
  noteIndex: number;
  hyphenAfter?: boolean;
  hyphen?: boolean;
  node: HTMLElement;
}

export interface CarolLayout {
  notePositions: Map<number | string, NotePosition>;
  lyricNodes: LyricNode[];
  systems: Measure[][];
}

function makeStaveNote(event: EngravedEvent): StaveNote {
  if (event.kind === 'rest') {
    const duration = event.vexDuration.endsWith('r') ? event.vexDuration : `${event.vexDuration}r`;
    return new StaveNote({ keys: ['b/4'], duration });
  }
  const note = new StaveNote({ keys: [event.vexKey as string], duration: event.vexDuration, autoStem: true });
  if (event.accidental) note.addModifier(new Accidental(event.accidental));
  if (event.fermata) note.addModifier(new Articulation('a@a').setPosition(3));
  return note;
}

function beamGroups(events: EngravedEvent[], notes: StaveNote[], carol: Carol): Beam[] {
  const beatUnit = carol.key.beatType === 8 ? 1.5 : 1;
  const groups: StaveNote[][] = [];
  let current: StaveNote[] = [];
  let currentBucket: number | null = null;
  events.forEach((event, index) => {
    const beamable = event.kind === 'note' && event.durQuarters < 1 - 1e-6;
    const bucket = Math.floor((event.beat + 1e-6) / beatUnit);
    if (!beamable || (current.length && bucket !== currentBucket)) {
      if (current.length > 1) groups.push(current);
      current = [];
      currentBucket = null;
    }
    if (beamable) {
      current.push(notes[index]);
      currentBucket = bucket;
    }
  });
  if (current.length > 1) groups.push(current);
  return groups.map((group) => new Beam(group));
}

interface SystemNote {
  note: StaveNote;
  event: EngravedEvent;
}

function drawSlursAndTies(context: ReturnType<Renderer['getContext']>, systemNotes: SystemNote[]) {
  for (let i = 0; i < systemNotes.length; i += 1) {
    const item = systemNotes[i];
    if (item.event.tieOut && systemNotes[i + 1]) {
      new StaveTie({ firstNote: item.note, lastNote: systemNotes[i + 1].note, firstIndexes: [0], lastIndexes: [0] }).setContext(context).draw();
    }
    if (item.event.slurStart) {
      let j = i + 1;
      while (j < systemNotes.length && !systemNotes[j].event.slurEnd) j += 1;
      if (j < systemNotes.length) new Curve(item.note, systemNotes[j].note, { thickness: 2 }).setContext(context).draw();
    }
  }
}

export function chordAtBeat(carol: Pick<Carol, 'chords'>, beat: number): string {
  let current = carol.chords[0]?.chord || '';
  carol.chords.forEach((change) => {
    if (change.beat <= beat + 1e-6) current = change.chord;
  });
  return current;
}

function placeLabel(systemEl: HTMLElement, o: { className: string; text: string; x: number; y: number; dataset?: Record<string, string> }) {
  const node = document.createElement('div');
  node.className = o.className;
  node.textContent = o.text;
  node.style.left = `${o.x}px`;
  node.style.top = `${o.y}px`;
  if (o.dataset) Object.entries(o.dataset).forEach(([k, v]) => (node.dataset[k] = v));
  systemEl.appendChild(node);
  return node;
}

export async function loadNotationFonts() {
  const { VexFlow } = await import('vexflow');
  try {
    await VexFlow.loadFonts('Bravura', 'Academico');
  } catch {
    /* falls back to the bundled default font */
  }
}

export function renderCarol(carol: Carol, host: HTMLElement, options: { width: number; languages: string[] }): CarolLayout {
  const width = Math.max(280, Math.floor(options.width));
  const langs = options.languages;
  const { maps, measures, slots, usable, systems, indexOf } = layoutSystems(carol, width, langs);

  host.innerHTML = '';
  const notePositions = new Map<number | string, NotePosition>();
  const lyricNodes: LyricNode[] = [];
  const lyricCount = Math.max(1, langs.length);
  const lyricStartY = 132;
  const svgHeight = lyricStartY + lyricCount * 26 + 18;
  const changed = new Set(carol.chords.map((c) => c.noteIndex));

  systems.forEach((systemMeasures, systemIndex) => {
    const systemEl = document.createElement('div');
    systemEl.className = 'sa-system';
    const svgHost = document.createElement('div');
    systemEl.appendChild(svgHost);
    host.appendChild(systemEl);

    const renderer = new Renderer(svgHost, Renderer.Backends.SVG);
    renderer.resize(width, svgHeight);
    const context = renderer.getContext();
    context.setFillStyle(INK);
    context.setStrokeStyle(INK);

    const songStart = systemIndex === 0;
    const minWidths = systemMeasures.map((m, i) => measureMinWidth(slots[indexOf(m)], i === 0, songStart && i === 0));
    const scale = usable / minWidths.reduce((a, b) => a + b, 0);
    const systemNotes: SystemNote[] = [];
    let x = SYSTEM_PAD_X;

    systemMeasures.forEach((measure, measureIndex) => {
      const measureWidth = Math.max(48, minWidths[measureIndex] * scale);
      const stave = new Stave(x, STAVE_Y, measureWidth);
      if (measureIndex === 0) {
        stave.addClef('treble');
        stave.addKeySignature(carol.key.vexKey);
        if (songStart) stave.addTimeSignature(`${carol.key.beats}/${carol.key.beatType}`);
      }
      stave.setContext(context).draw();

      const notes = measure.events.map(makeStaveNote);
      const voice = new Voice({
        numBeats: Math.max(1, Math.round((measure.endBeat - measure.startBeat) * 4)),
        beatValue: 16,
      }).setMode(Voice.Mode.SOFT);
      voice.addTickables(notes);
      const formatWidth = Math.max(36, measureWidth - (measureIndex === 0 ? prefixWidth(songStart) : 16));
      new Formatter().joinVoices([voice]).format([voice], formatWidth);
      voice.draw(context, stave);
      beamGroups(measure.events, notes, carol).forEach((beam) => beam.setContext(context).draw());

      notes.forEach((note, noteIndex) => {
        const event = measure.events[noteIndex];
        systemNotes.push({ note, event });
        if (event.kind !== 'note') return;
        const box = note.getBoundingBox();
        const headX = note.getAbsoluteX() + 7;
        const headY = note.getYs()[0];
        const idx = event.soundingIndex as number;
        if (!event.continuation) {
          notePositions.set(idx, { x: headX, y: headY, top: Math.min(headY, box.getY()), systemIndex, systemEl, beat: event.beat });
        } else {
          notePositions.set(`cont-${idx}-${event.beat}`, { x: headX, y: headY, top: Math.min(headY, box.getY()), systemIndex, systemEl, beat: event.beat });
        }
      });
      x += measureWidth;
    });

    drawSlursAndTies(context, systemNotes);

    // ── Chord symbols: placed over their notes, then separated so none can overlap ─────────────
    const chordSpecs: { text: string; x: number; courtesy: boolean }[] = [];
    const firstSounding = systemMeasures.flatMap((m) => m.events).find((e) => e.kind === 'note' && !e.continuation);
    if (firstSounding) {
      const pos = notePositions.get(firstSounding.soundingIndex as number);
      const chord = chordAtBeat(carol, firstSounding.beat);
      if (pos && chord) chordSpecs.push({ text: chord, x: pos.x, courtesy: !changed.has(firstSounding.soundingIndex as number) });
    }
    carol.chords.forEach((change) => {
      let pos = notePositions.get(change.noteIndex);
      if ((!pos || pos.systemIndex !== systemIndex) && !change.aligned) pos = notePositions.get(`cont-${change.noteIndex}-${change.beat}`);
      if (!pos || pos.systemIndex !== systemIndex) return;
      if (firstSounding && change.noteIndex === firstSounding.soundingIndex && change.aligned) return;
      chordSpecs.push({ text: change.chord, x: pos.x, courtesy: false });
    });
    const chordNodes = chordSpecs.map((spec) =>
      placeLabel(systemEl, { className: `sa-chord${spec.courtesy ? ' courtesy' : ''}`, text: spec.text, x: spec.x, y: 14 }),
    );
    const placed = separateLabels(
      chordSpecs.map((spec, i) => ({ x: spec.x, w: chordNodes[i].offsetWidth || chordLabelWidth(spec.text) })),
      CHORD_MIN_GAP,
      2,
      width - 2,
    );
    chordNodes.forEach((node, i) => {
      node.style.left = `${placed[i]}px`;
    });

    // ── Lyrics ─────────────────────────────────────────────────────────────────────────────────
    langs.forEach((lang, langIndex) => {
      const meta = carol.languages.find((item) => item.id === lang);
      const y = lyricStartY + langIndex * 26;
      const row: { syl: { noteIndex: number; hyphenAfter?: boolean }; x: number }[] = [];
      [...(maps[lang]?.values() ?? [])].forEach((syl) => {
        const pos = notePositions.get(syl.noteIndex);
        if (!pos || pos.systemIndex !== systemIndex) return;
        const node = placeLabel(systemEl, {
          className: `sa-lyric${meta?.italic ? ' italic' : ''}`,
          text: syl.text,
          x: pos.x,
          y,
          dataset: { lang, note: String(syl.noteIndex) },
        });
        lyricNodes.push({ lang, noteIndex: syl.noteIndex, hyphenAfter: syl.hyphenAfter, node });
        row.push({ syl, x: pos.x });
      });
      row.sort((a, b) => a.x - b.x);
      row.forEach((item, i) => {
        if (!item.syl.hyphenAfter) return;
        const next = row[i + 1];
        // Mid-system: centred between the two syllables. At a system end (only when unavoidable): just after the syllable.
        const hx = next ? (item.x + next.x) / 2 : Math.min(width - 16, item.x + 18);
        const hyphen = placeLabel(systemEl, { className: 'sa-hyphen', text: '-', x: hx, y, dataset: { lang, hyphenFrom: String(item.syl.noteIndex) } });
        lyricNodes.push({ lang, noteIndex: item.syl.noteIndex, hyphen: true, node: hyphen });
      });
    });
  });

  return { notePositions, lyricNodes, systems };
}

export function activeSyllableNote(carol: Pick<Carol, 'lyrics'>, lang: string, soundingIndex: number): number | null {
  let current: number | null = null;
  for (const syl of carol.lyrics[lang] || []) {
    if (syl.noteIndex > soundingIndex) break;
    if (!syl.skip && syl.text) current = syl.noteIndex;
  }
  return current;
}
