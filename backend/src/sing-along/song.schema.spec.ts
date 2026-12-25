import * as fs from 'fs';
import * as path from 'path';
import { crossCheck, createSongSchema, lyricsTracksSchema, slugifyTag, timingDataSchema, upsertDraftSchema } from './song.schema';

const DIR = path.join(__dirname, '..', '..', 'prisma', 'seeds', 'sing-along');
const slugs: string[] = JSON.parse(fs.readFileSync(path.join(DIR, 'catalog.json'), 'utf8'));
const load = (slug: string) => JSON.parse(fs.readFileSync(path.join(DIR, `${slug}.json`), 'utf8'));

describe('seeded carols', () => {
  it('ships all six', () => {
    expect(slugs).toHaveLength(6);
  });

  it.each(slugs)('%s validates as a createable song', (slug) => {
    const song = load(slug);
    const res = createSongSchema.safeParse({ ...song, status: undefined });
    expect(res.success ? [] : res.error.issues).toEqual([]);
    expect(crossCheck(song.timing_data, song.lyrics_tracks)).toEqual([]);
    expect(upsertDraftSchema.safeParse(song).success).toBe(true);
  });

  it.each(slugs)('%s keeps its stanzas markdown', (slug) => {
    expect(load(slug).lyrics_tracks.stanzasMarkdown).toMatch(/- Words:/);
  });
});

describe('malformed payloads', () => {
  const good = () => load('silent-night');

  it('rejects missing key fields', () => {
    const t = good().timing_data;
    delete t.key.vexKey;
    expect(timingDataSchema.safeParse(t).success).toBe(false);
  });

  it('rejects unordered tempos', () => {
    const t = good().timing_data;
    t.bpmSlow = 200;
    expect(timingDataSchema.safeParse(t).success).toBe(false);
  });

  it('rejects an engraved note without soundingIndex or pointing past the notes', () => {
    const t = good().timing_data;
    t.engraved[0].soundingIndex = 9999;
    expect(timingDataSchema.safeParse(t).success).toBe(false);
    const u = good().timing_data;
    delete u.engraved[0].soundingIndex;
    expect(timingDataSchema.safeParse(u).success).toBe(false);
  });

  it('rejects default languages that were never declared and missing tracks', () => {
    const l = good().lyrics_tracks;
    l.defaultLanguages = ['klingon'];
    expect(lyricsTracksSchema.safeParse(l).success).toBe(false);
    const m = good().lyrics_tracks;
    delete m.lyrics.german;
    expect(lyricsTracksSchema.safeParse(m).success).toBe(false);
  });

  it('cross-checks lyric and chord note indexes', () => {
    const song = good();
    song.lyrics_tracks.lyrics.english[0].noteIndex = 500;
    song.timing_data.chords[0].noteIndex = 500;
    expect(crossCheck(song.timing_data, song.lyrics_tracks)).toHaveLength(2);
  });

  it('rejects bad slugs and any status on the MCP schema', () => {
    expect(createSongSchema.safeParse({ ...good(), slug: 'Not A Slug' }).success).toBe(false);
    expect(upsertDraftSchema.safeParse({ ...good(), status: 'published' }).success).toBe(false);
  });
});

describe('slugifyTag', () => {
  it('normalises names', () => {
    expect(slugifyTag(' Christmas Carols! ')).toBe('christmas-carols');
    expect(slugifyTag('Noël')).toBe('noel');
  });
});
