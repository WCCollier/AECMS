import { z } from 'zod';

/**
 * The player's data contract (see frontend/components/sing-along). Validation is deliberately
 * strict about what the player dereferences and loose about everything else, so engraver
 * metadata (source strings, etc.) can ride along without being rejected.
 */

const num = z.number().finite();
const beat = num.min(0);

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const slugSchema = z.string().min(1).max(160).regex(SLUG_PATTERN, 'slug must be lowercase letters, digits and single hyphens');

export const keySchema = z.looseObject({
  tonic: z.string().min(1).max(16),
  mode: z.string().min(1).max(16),
  fifths: z.number().int().min(-7).max(7),
  vexKey: z.string().min(1).max(8),
  beats: z.number().int().min(1).max(32),
  beatType: z.number().int().min(1).max(32),
  barQuarters: num.positive(),
  pickupQuarters: num.min(0),
});

const soundingNote = z.looseObject({
  index: z.number().int().min(0),
  beat,
  durQuarters: num.positive(),
  midi: z.number().int().min(0).max(127),
});

const engravedEvent = z
  .looseObject({
    kind: z.enum(['note', 'rest']),
    beat,
    durQuarters: num.positive(),
    vexDuration: z.string().min(1).max(8),
    vexKey: z.string().max(8).optional(),
    midi: z.number().int().min(0).max(127).optional(),
    accidental: z.string().max(4).nullish(),
    dots: z.number().int().min(0).max(3).optional(),
    tieOut: z.boolean().optional(),
    slurStart: z.boolean().optional(),
    slurEnd: z.boolean().optional(),
    fermata: z.boolean().optional(),
    continuation: z.boolean().optional(),
    soundingIndex: z.number().int().min(0).optional(),
  })
  .superRefine((e, ctx) => {
    if (e.kind === 'note') {
      if (!e.vexKey) ctx.addIssue({ code: 'custom', message: 'note events need vexKey', path: ['vexKey'] });
      if (e.soundingIndex === undefined) ctx.addIssue({ code: 'custom', message: 'note events need soundingIndex', path: ['soundingIndex'] });
    }
  });

const chordChange = z.looseObject({
  chord: z.string().min(1).max(24),
  beat,
  noteIndex: z.number().int().min(0),
  aligned: z.boolean().optional(),
});

const chordEvent = z.looseObject({
  beat_quarter: beat,
  chord: z.string().min(1).max(24),
});

export const timingDataSchema = z
  .looseObject({
    key: keySchema,
    bpmSlow: num.min(20).max(300),
    bpmNormal: num.min(20).max(300),
    bpmFull: num.min(20).max(300),
    totalBeats: num.positive(),
    notes: z.array(soundingNote).min(1).max(5000),
    engraved: z.array(engravedEvent).min(1).max(8000),
    chords: z.array(chordChange).max(5000),
    chordEvents: z.array(chordEvent).max(8000),
    sourceNoteCount: z.number().int().min(0).optional(),
    soundingNoteCount: z.number().int().min(0).optional(),
  })
  .superRefine((t, ctx) => {
    if (!(t.bpmSlow <= t.bpmNormal && t.bpmNormal <= t.bpmFull)) {
      ctx.addIssue({ code: 'custom', message: 'expected bpmSlow <= bpmNormal <= bpmFull', path: ['bpmNormal'] });
    }
    t.notes.forEach((n, i) => {
      if (n.index !== i) ctx.addIssue({ code: 'custom', message: `notes[${i}].index must equal its position`, path: ['notes', i, 'index'] });
    });
    t.engraved.forEach((e, i) => {
      if (e.kind === 'note' && e.soundingIndex! >= t.notes.length) {
        ctx.addIssue({ code: 'custom', message: `engraved[${i}].soundingIndex points past the last note`, path: ['engraved', i, 'soundingIndex'] });
      }
    });
  });

const syllable = z.looseObject({
  noteIndex: z.number().int().min(0),
  text: z.string().max(80),
  hyphenAfter: z.boolean().optional(),
  skip: z.boolean().optional(),
});

const language = z.looseObject({
  id: z.string().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/),
  label: z.string().min(1).max(64),
  italic: z.boolean().optional(),
  ignoreMelismata: z.boolean().optional(),
});

export const lyricsTracksSchema = z
  .looseObject({
    languages: z.array(language).min(1).max(6),
    defaultLanguages: z.array(z.string()).min(1).max(6),
    lyrics: z.record(z.string(), z.array(syllable).max(5000)),
    stanzasMarkdown: z.string().max(100_000).optional(),
  })
  .superRefine((l, ctx) => {
    const ids = new Set(l.languages.map((x) => x.id));
    if (ids.size !== l.languages.length) ctx.addIssue({ code: 'custom', message: 'language ids must be unique', path: ['languages'] });
    l.defaultLanguages.forEach((id, i) => {
      if (!ids.has(id)) ctx.addIssue({ code: 'custom', message: `defaultLanguages[${i}] "${id}" is not a declared language`, path: ['defaultLanguages', i] });
    });
    for (const id of ids) {
      if (!Array.isArray(l.lyrics[id])) ctx.addIssue({ code: 'custom', message: `lyrics is missing a track for language "${id}"`, path: ['lyrics', id] });
    }
  });

/** Checks that cross both blobs (lyrics point at real notes; chords point at real notes). */
export function crossCheck(timing: TimingData, lyrics: LyricsTracks): string[] {
  const errors: string[] = [];
  const n = timing.notes.length;
  for (const [lang, track] of Object.entries(lyrics.lyrics)) {
    track.forEach((s, i) => {
      if (s.noteIndex >= n) errors.push(`lyrics.${lang}[${i}].noteIndex ${s.noteIndex} points past the last note`);
    });
  }
  timing.chords.forEach((c, i) => {
    if (c.noteIndex >= n) errors.push(`chords[${i}].noteIndex ${c.noteIndex} points past the last note`);
  });
  return errors;
}

export type TimingData = z.infer<typeof timingDataSchema>;
export type LyricsTracks = z.infer<typeof lyricsTracksSchema>;

const nullableText = (max: number) => z.string().trim().max(max).nullish();

const metadataShape = {
  title: z.string().trim().min(1).max(255),
  subtitle: nullableText(255),
  attribution: z.string().max(20_000).nullish(),
  key_signature: nullableText(64),
  time_signature: nullableText(32),
  default_bpm: z.number().int().min(20).max(300).optional(),
  display_order: z.number().int().min(-100000).max(100000).optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
};

export const createSongSchema = z.object({
  slug: slugSchema,
  ...metadataShape,
  status: z.enum(['draft', 'published']).optional(),
  timing_data: timingDataSchema,
  lyrics_tracks: lyricsTracksSchema,
});

export const updateSongSchema = z
  .object({ slug: slugSchema, ...metadataShape, timing_data: timingDataSchema, lyrics_tracks: lyricsTracksSchema })
  .partial();

/** MCP upsert: no status field exists, by design. Unknown keys are rejected. */
export const upsertDraftSchema = z.strictObject({
  slug: slugSchema,
  ...metadataShape,
  timing_data: timingDataSchema,
  lyrics_tracks: lyricsTracksSchema,
});

export const statusSchema = z.object({ status: z.enum(['draft', 'published']) });

export type CreateSongInput = z.infer<typeof createSongSchema>;
export type UpdateSongInput = z.infer<typeof updateSongSchema>;

/** Turns zod issues into short human strings: "timing_data.notes.3.midi: ..." */
export function formatIssues(error: z.ZodError, limit = 20): string[] {
  return error.issues.slice(0, limit).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}

export function slugifyTag(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}
