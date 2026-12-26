/** Public sing-along API shapes and the assembled "carol" the player works with. */

export interface SingAlongTag {
  id: string;
  name: string;
  slug: string;
}
export interface SingAlongTagCount extends SingAlongTag {
  count: number;
}

export interface SingAlongSongMeta {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  attribution: string | null;
  key_signature: string | null;
  time_signature: string | null;
  default_bpm: number;
  status: 'draft' | 'published';
  display_order: number;
  tags: SingAlongTag[];
  updated_at?: string;
}

export interface SingAlongList {
  songs: SingAlongSongMeta[];
  tags: SingAlongTagCount[];
}

export interface CarolKey {
  tonic: string;
  mode: string;
  fifths: number;
  vexKey: string;
  beats: number;
  beatType: number;
  barQuarters: number;
  pickupQuarters: number;
}

export interface SoundingNote {
  index: number;
  beat: number;
  durQuarters: number;
  midi: number;
}

export interface EngravedEvent {
  kind: 'note' | 'rest';
  beat: number;
  durQuarters: number;
  vexDuration: string;
  vexKey?: string;
  midi?: number;
  accidental?: string | null;
  dots?: number;
  tieOut?: boolean;
  slurStart?: boolean;
  slurEnd?: boolean;
  fermata?: boolean;
  continuation?: boolean;
  soundingIndex?: number;
}

export interface ChordChange {
  chord: string;
  beat: number;
  noteIndex: number;
  aligned?: boolean;
}

export interface ChordEvent {
  beat_quarter: number;
  chord: string;
}

export interface Syllable {
  noteIndex: number;
  text: string;
  hyphenAfter?: boolean;
  skip?: boolean;
}

export interface CarolLanguage {
  id: string;
  label: string;
  italic?: boolean;
  ignoreMelismata?: boolean;
}

export interface TimingData {
  key: CarolKey;
  bpmSlow: number;
  bpmNormal: number;
  bpmFull: number;
  totalBeats: number;
  notes: SoundingNote[];
  engraved: EngravedEvent[];
  chords: ChordChange[];
  chordEvents: ChordEvent[];
}

export interface LyricsTracks {
  languages: CarolLanguage[];
  defaultLanguages: string[];
  lyrics: Record<string, Syllable[]>;
  stanzasMarkdown?: string;
}

export interface SingAlongSong extends SingAlongSongMeta {
  timing_data: TimingData;
  lyrics_tracks: LyricsTracks;
}

/** Everything the renderer and synth need, flattened from `timing_data` + `lyrics_tracks`. */
export interface Carol extends TimingData {
  title: string;
  subtitle: string | null;
  languages: CarolLanguage[];
  defaultLanguages: string[];
  lyrics: Record<string, Syllable[]>;
}

export function buildCarol(song: Pick<SingAlongSong, 'title' | 'subtitle' | 'timing_data' | 'lyrics_tracks'>): Carol {
  const { timing_data: t, lyrics_tracks: l } = song;
  return {
    ...t,
    title: song.title,
    subtitle: song.subtitle,
    languages: l.languages,
    defaultLanguages: l.defaultLanguages,
    lyrics: l.lyrics,
  };
}
