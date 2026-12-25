/** Web Audio melody + chord synth with an iPhone-safe unlock. Pure browser API; no network, no samples. */
import type { Carol } from './types';

const NOTE_INDEX: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

export function midiToFreq(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export interface ParsedChord {
  root: number;
  intervals: number[];
  bass: number | null;
  label: string;
}

export function parseChord(symbol: string): ParsedChord {
  const match = /^([A-G](?:#|b)?)(.*)$/.exec(symbol);
  if (!match) return { root: 0, intervals: [0, 4, 7], bass: null, label: symbol };
  let rest = match[2] || '';
  let bass: number | null = null;
  const slash = rest.indexOf('/');
  if (slash >= 0) {
    bass = NOTE_INDEX[rest.slice(slash + 1)] ?? null;
    rest = rest.slice(0, slash);
  }
  let intervals = [0, 4, 7];
  if (rest.startsWith('m7')) intervals = [0, 3, 7, 10];
  else if (rest.startsWith('maj7')) intervals = [0, 4, 7, 11];
  else if (rest.startsWith('m')) intervals = [0, 3, 7];
  else if (rest.startsWith('dim')) intervals = [0, 3, 6];
  else if (rest.startsWith('aug')) intervals = [0, 4, 8];
  else if (rest.startsWith('7')) intervals = [0, 4, 7, 10];
  if (rest.includes('7') && !intervals.includes(10) && !intervals.includes(11)) intervals = [...intervals, 10];
  return { root: NOTE_INDEX[match[1]] ?? 0, intervals, bass, label: symbol };
}

/** [bass, ...chord tones] as MIDI numbers. */
export function chordVoicing(symbol: string): number[] {
  const chord = parseChord(symbol);
  const bass = 36 + (chord.bass ?? chord.root);
  const tones = chord.intervals.map((interval) => {
    let midi = 48 + ((chord.root + interval) % 12);
    if (midi < 50) midi += 12;
    return midi;
  });
  return [bass, ...tones];
}

function createPianoVoice(ctx: AudioContext, dest: AudioNode, freq: number, time: number, duration: number, velocity: number) {
  const partials = [
    { mul: 1, gain: 1.0, decay: 1.0 },
    { mul: 2, gain: 0.42, decay: 0.72 },
    { mul: 3, gain: 0.18, decay: 0.5 },
    { mul: 4.01, gain: 0.1, decay: 0.38 },
    { mul: 5.02, gain: 0.05, decay: 0.28 },
  ];
  const end = time + Math.max(0.08, duration);
  partials.forEach((partial) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * partial.mul, time);
    const peak = velocity * partial.gain;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(peak, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.35), time + Math.min(0.28, duration * 0.45));
    gain.gain.exponentialRampToValueAtTime(0.0001, end + 0.18 * partial.decay);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(end + 0.25);
  });
}

type Playable = Pick<Carol, 'notes' | 'chordEvents' | 'totalBeats'>;

export class CarolAudio {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private unlocked = false;

  async unlock(): Promise<AudioContext> {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 4200;
      this.master.connect(filter);
      filter.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      await Promise.race([this.ctx.resume(), new Promise((resolve) => setTimeout(resolve, 400))]);
    }
    if (!this.unlocked) {
      // iOS only starts audio inside a user gesture: play one silent sample.
      const buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.ctx.destination);
      src.start(0);
      this.unlocked = true;
    }
    return this.ctx;
  }

  get running(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  stopAll() {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(this.master.gain.value, t);
    this.master.gain.linearRampToValueAtTime(0.0001, t + 0.03);
    window.setTimeout(() => {
      if (!this.master || !this.ctx) return;
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setValueAtTime(0.9, this.ctx.currentTime);
    }, 50);
  }

  /** Schedules everything from `fromBeat`; returns the audio-clock time of that beat. */
  schedule(carol: Playable, fromBeat: number, bpm: number): number | undefined {
    const ctx = this.ctx;
    if (!ctx || !this.master) return undefined;
    const startTime = ctx.currentTime + 0.04;
    const secPerBeat = 60 / bpm;
    const melodyBus = ctx.createGain();
    const chordBus = ctx.createGain();
    melodyBus.gain.value = 0.22;
    chordBus.gain.value = 0.11;
    melodyBus.connect(this.master);
    chordBus.connect(this.master);

    carol.notes.forEach((note) => {
      const noteEnd = note.beat + note.durQuarters;
      if (noteEnd <= fromBeat + 0.001) return;
      const startBeat = Math.max(note.beat, fromBeat);
      const time = startTime + (startBeat - fromBeat) * secPerBeat;
      createPianoVoice(ctx, melodyBus, midiToFreq(note.midi), time, (noteEnd - startBeat) * secPerBeat * 0.96, 0.9);
    });

    const events = carol.chordEvents || [];
    events.forEach((event, index) => {
      const nextBeat = index + 1 < events.length ? events[index + 1].beat_quarter : carol.totalBeats;
      if (nextBeat <= fromBeat + 0.001) return;
      const startBeat = Math.max(event.beat_quarter, fromBeat);
      const time = startTime + (startBeat - fromBeat) * secPerBeat;
      const dur = (nextBeat - startBeat) * secPerBeat;
      chordVoicing(event.chord).forEach((midi, voice) => {
        createPianoVoice(ctx, chordBus, midiToFreq(midi), time, dur * 0.92, voice === 0 ? 0.7 : 0.45);
      });
    });
    return startTime;
  }
}
