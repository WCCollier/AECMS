'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '@/lib/api';
import { CarolAudio } from './audio';
import { Stanzas } from './Stanzas';
import { buildCarol, type Carol, type SingAlongList, type SingAlongSong } from './types';
import type { CarolLayout } from './notation';
import './sing-along.css';

type Notation = typeof import('./notation');

const MIN_BPM = 40;
const MAX_BPM = 140;
const clampBpm = (bpm: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, bpm));

function formatTime(seconds: number) {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

interface Engine {
  carol: Carol | null;
  layout: CarolLayout | null;
  notation: Notation | null;
  audio: CarolAudio;
  bpm: number;
  beat: number;
  playing: boolean;
  anchorBeat: number;
  anchorTime: number;
  scrubbing: boolean;
  raf: number;
  languages: string[];
  fontsLoaded?: boolean;
}

export function SingAlongPlayer({ title, initial }: { title: string; initial?: SingAlongList | null }) {
  const [list, setList] = useState<SingAlongList | null>(initial ?? null);
  const [listError, setListError] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  const [song, setSong] = useState<SingAlongSong | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [languages, setLanguages] = useState<string[]>([]);
  const [bpm, setBpmState] = useState(80);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);

  const eng = useRef<Engine>({
    carol: null, layout: null, notation: null, audio: new CarolAudio(), bpm: 80, beat: 0, playing: false,
    anchorBeat: 0, anchorTime: 0, scrubbing: false, raf: 0, languages: [],
  });
  const viewportRef = useRef<HTMLDivElement>(null);
  const scoreRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrubRef = useRef<HTMLInputElement>(null);
  const timeNowRef = useRef<HTMLSpanElement>(null);
  const timeEndRef = useRef<HTMLSpanElement>(null);
  const chordNowRef = useRef<HTMLSpanElement>(null);

  const carol = useMemo(() => (song ? buildCarol(song) : null), [song]);

  // ── Song list ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (list) return;
    let live = true;
    api
      .get<SingAlongList>('/sing-along/songs')
      .then((r) => live && setList(r.data))
      .catch(() => live && setListError('Could not load the songs.'));
    return () => {
      live = false;
    };
  }, [list]);

  const visibleSongs = useMemo(
    () => (list ? list.songs.filter((s) => !tag || s.tags.some((t) => t.slug === tag)) : []),
    [list, tag],
  );

  useEffect(() => {
    if (!visibleSongs.length) return;
    if (!slug || !visibleSongs.some((s) => s.slug === slug)) setSlug(visibleSongs[0].slug);
  }, [visibleSongs, slug]);

  // ── Song data ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!slug) return;
    let live = true;
    pausePlayback();
    setLoadError(null);
    api
      .get<SingAlongSong>(`/sing-along/songs/${encodeURIComponent(slug)}`)
      .then((r) => {
        if (!live) return;
        setSong(r.data);
        setLanguages(r.data.lyrics_tracks.defaultLanguages.slice());
        setBpmState(clampBpm(r.data.timing_data.bpmNormal));
        eng.current.beat = 0;
      })
      .catch(() => live && setLoadError('Could not load this song.'));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  // ── Engine helpers (imperative: they run per animation frame) ─────────────
  const clockNow = () => {
    const e = eng.current;
    return e.audio.running && e.audio.ctx ? e.audio.ctx.currentTime : performance.now() / 1000;
  };

  const currentBeat = () => {
    const e = eng.current;
    if (!e.playing || !e.carol) return e.beat;
    return Math.min(e.carol.totalBeats, e.anchorBeat + ((clockNow() - e.anchorTime) * e.bpm) / 60);
  };

  const soundingIndexAt = (beat: number) => {
    const notes = eng.current.carol!.notes;
    let index = 0;
    for (let i = 0; i < notes.length; i += 1) {
      if (notes[i].beat <= beat + 1e-4) index = i;
      else break;
    }
    return index;
  };

  const notePoint = (index: number) => {
    const pos = eng.current.layout?.notePositions.get(index);
    if (!pos) return null;
    const top = pos.systemEl.offsetTop;
    return { x: pos.x, y: top + pos.y, top: top + pos.top };
  };

  const ballPose = (beat: number) => {
    const { carol: c, bpm: tempo } = eng.current;
    if (!c) return null;
    const index = soundingIndexAt(beat);
    const note = c.notes[index];
    const next = c.notes[index + 1];
    const here = notePoint(index);
    if (!here) return null;
    const nextPoint = next ? notePoint(index + 1) : null;
    if (!next || !nextPoint) return { x: here.x, y: here.top - 16, squash: 1 };
    const secPerBeat = 60 / tempo;
    const gapSec = Math.max(0.05, (next.beat - note.beat) * secPerBeat);
    const hopSec = Math.min(0.55, Math.max(0.18, gapSec * 0.45));
    const takeoff = Math.max(note.beat, next.beat - hopSec / secPerBeat);
    if (beat < takeoff) return { x: here.x, y: here.top - 16, squash: beat - note.beat < 0.08 ? 0.86 : 1 };
    const t = Math.min(1, Math.max(0, (beat - takeoff) / Math.max(0.001, next.beat - takeoff)));
    const baseY = here.top + (nextPoint.top - here.top) * t;
    const dist = Math.hypot(nextPoint.x - here.x, nextPoint.top - here.top);
    const apex = Math.min(78, 28 + dist * 0.18);
    return {
      x: here.x + (nextPoint.x - here.x) * t,
      y: baseY - 16 - Math.sin(Math.PI * t) * apex,
      squash: t > 0.92 ? 0.88 : 1,
    };
  };

  const drawBall = (beat: number) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const pose = ballPose(beat);
    if (!pose) return;
    const radius = 11;
    ctx.save();
    ctx.translate(pose.x, pose.y);
    ctx.scale(1 / pose.squash, pose.squash);
    ctx.beginPath();
    ctx.fillStyle = 'rgba(40, 20, 10, 0.18)';
    ctx.ellipse(2, radius + 8, radius * 0.9, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    const gradient = ctx.createRadialGradient(-3, -4, 2, 0, 0, radius);
    gradient.addColorStop(0, '#ffd0d6');
    gradient.addColorStop(0.35, '#e23a4d');
    gradient.addColorStop(1, '#8d1024');
    ctx.beginPath();
    ctx.fillStyle = gradient;
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.arc(-3.5, -4, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const highlightLyrics = (beat: number) => {
    const e = eng.current;
    if (!e.layout || !e.carol || !e.notation) return;
    const sounding = soundingIndexAt(beat);
    const active = new Set<string>();
    e.languages.forEach((lang) => {
      const noteIndex = e.notation!.activeSyllableNote(e.carol!, lang, sounding);
      if (noteIndex != null) active.add(`${lang}:${noteIndex}`);
    });
    e.layout.lyricNodes.forEach((item) => item.node.classList.toggle('active', active.has(`${item.lang}:${item.noteIndex}`)));
  };

  const ensureVisible = (beat: number) => {
    const e = eng.current;
    const view = viewportRef.current;
    if (!view || !e.carol || typeof view.scrollTo !== 'function') return;
    const index = soundingIndexAt(beat);
    const a = notePoint(index);
    const b = notePoint(Math.min(e.carol.notes.length - 1, index + 1));
    if (!a) return;
    const top = Math.min(a.top, b ? b.top : a.top) - 36;
    const bottom = Math.max(a.top, b ? b.top : a.top) + 90;
    const viewTop = view.scrollTop;
    const viewBottom = viewTop + view.clientHeight;
    const note = e.carol.notes[index];
    if (beat < note.beat + note.durQuarters - 0.02) {
      // Never scroll away from a note while it is still sounding.
      if (a.top < viewTop + 12 || a.top > viewBottom - 24) view.scrollTo({ top: Math.max(0, a.top - 48), behavior: 'smooth' });
      return;
    }
    if (top < viewTop + 8 || bottom > viewBottom - 8) view.scrollTo({ top: Math.max(0, top - 12), behavior: 'smooth' });
  };

  const updateTransport = (beat: number) => {
    const e = eng.current;
    if (!e.carol) return;
    const total = e.carol.totalBeats;
    if (scrubRef.current && !e.scrubbing) scrubRef.current.value = String(Math.round((beat / total) * 1000));
    if (timeNowRef.current) timeNowRef.current.textContent = formatTime((beat * 60) / e.bpm);
    if (timeEndRef.current) timeEndRef.current.textContent = formatTime((total * 60) / e.bpm);
    if (chordNowRef.current) {
      let chord = e.carol.chords[0]?.chord || '';
      e.carol.chords.forEach((c) => {
        if (c.beat <= beat + 1e-4) chord = c.chord;
      });
      chordNowRef.current.textContent = chord;
    }
  };

  const updateVisuals = (beat: number) => {
    const e = eng.current;
    if (!e.carol) return;
    updateTransport(beat);
    if (!e.layout) return;
    highlightLyrics(beat);
    drawBall(beat);
    ensureVisible(beat);
  };

  const tick = () => {
    const e = eng.current;
    if (!e.carol) return;
    const beat = currentBeat();
    e.beat = beat;
    updateVisuals(beat);
    if (e.playing && beat >= e.carol.totalBeats - 0.001) {
      pausePlayback();
      e.beat = e.carol.totalBeats;
      updateVisuals(e.beat);
      return;
    }
    if (e.playing) e.raf = requestAnimationFrame(tick);
  };

  async function startPlayback() {
    const e = eng.current;
    if (!e.carol) return;
    try {
      await Promise.race([e.audio.unlock(), new Promise((_, reject) => setTimeout(() => reject(new Error('audio unlock timeout')), 800))]);
    } catch (err) {
      console.warn(err);
    }
    e.audio.stopAll();
    const startTime = e.audio.running ? e.audio.schedule(e.carol, e.beat, e.bpm) : undefined;
    e.playing = true;
    e.anchorBeat = e.beat;
    e.anchorTime = startTime ?? clockNow() + 0.04;
    setPlaying(true);
    cancelAnimationFrame(e.raf);
    e.raf = requestAnimationFrame(tick);
  }

  function pausePlayback() {
    const e = eng.current;
    e.beat = currentBeat();
    e.playing = false;
    e.audio.stopAll();
    cancelAnimationFrame(e.raf);
    setPlaying(false);
    if (e.carol) updateVisuals(e.beat);
  }

  const applyBpm = (value: number) => {
    const e = eng.current;
    const beat = currentBeat();
    e.bpm = clampBpm(value);
    e.beat = beat;
    setBpmState(e.bpm);
    if (e.playing) void startPlayback();
    else updateVisuals(e.beat);
  };

  // ── Layout (re-run when the song, the language mix or the width changes) ──
  const layoutScore = useCallback(async () => {
    const e = eng.current;
    const host = scoreRef.current;
    const viewport = viewportRef.current;
    if (!e.carol || !host || !viewport || !languages.length) return;
    const notation = (e.notation ??= await import('./notation'));
    if (!e.fontsLoaded) {
      await notation.loadNotationFonts();
      e.fontsLoaded = true;
    }
    if (eng.current.carol !== e.carol) return; // a newer song replaced this one while fonts loaded
    const width = Math.max(280, Math.min(Math.floor(window.innerWidth - 28), Math.floor((viewport.clientWidth || window.innerWidth) - 12)));
    e.layout = notation.renderCarol(e.carol, host, { width, languages });
    const canvas = canvasRef.current;
    if (canvas) {
      const cssWidth = Math.max(1, host.scrollWidth);
      const cssHeight = Math.max(1, host.scrollHeight);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(cssWidth * dpr));
      canvas.height = Math.max(1, Math.floor(cssHeight * dpr));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
    }
    setReady(true);
    updateVisuals(currentBeat());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [languages]);

  useEffect(() => {
    const e = eng.current;
    e.carol = carol;
    e.layout = null;
    e.languages = languages;
    if (!carol) return;
    e.bpm = clampBpm(bpm);
    void layoutScore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carol, languages, layoutScore]);

  useEffect(() => {
    eng.current.bpm = bpm;
  }, [bpm]);

  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void layoutScore(), 120);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.clearTimeout(timer);
    };
  }, [layoutScore]);

  useEffect(() => {
    const e = eng.current;
    const unlock = () => void e.audio.unlock().catch(() => undefined);
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('touchend', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchend', unlock);
      window.removeEventListener('keydown', unlock);
      cancelAnimationFrame(e.raf);
      e.playing = false;
      e.audio.stopAll();
    };
  }, []);

  // ── UI handlers ───────────────────────────────────────────────────────────
  const onPlay = async () => {
    const e = eng.current;
    if (!e.carol) return;
    await e.audio.unlock().catch(() => undefined);
    if (e.playing) {
      pausePlayback();
      return;
    }
    if (e.beat >= e.carol.totalBeats - 0.01) e.beat = 0;
    await startPlayback();
  };

  const onReset = () => {
    const e = eng.current;
    const wasPlaying = e.playing;
    e.beat = 0;
    if (wasPlaying) void startPlayback();
    else updateVisuals(0);
    if (viewportRef.current && typeof viewportRef.current.scrollTo === 'function') viewportRef.current.scrollTo({ top: 0 });
  };

  const onScrubInput = (value: number) => {
    const e = eng.current;
    if (!e.carol) return;
    e.beat = (value / 1000) * e.carol.totalBeats;
    if (e.playing) {
      e.audio.stopAll();
      e.playing = false;
      setPlaying(false);
    }
    updateVisuals(e.beat);
  };

  const onScrubCommit = (value: number) => {
    const e = eng.current;
    if (!e.carol) return;
    e.scrubbing = false;
    const wasPlaying = e.playing;
    e.beat = Math.max(0, Math.min(e.carol.totalBeats, (value / 1000) * e.carol.totalBeats));
    if (wasPlaying) void startPlayback();
    else updateVisuals(e.beat);
  };

  const langModes = useMemo(() => {
    const langs = song?.lyrics_tracks.languages ?? [];
    if (langs.length < 2) return [];
    return [
      { id: 'both', label: 'Both', values: langs.map((l) => l.id) },
      ...langs.map((l) => ({ id: l.id, label: l.label, values: [l.id] })),
    ];
  }, [song]);

  const presets = song
    ? [
        { id: 'slow', label: 'Slow', bpm: song.timing_data.bpmSlow },
        { id: 'normal', label: 'Normal', bpm: song.timing_data.bpmNormal },
        { id: 'full', label: 'Full', bpm: song.timing_data.bpmFull },
      ]
    : [];
  const tempoMin = song ? Math.max(MIN_BPM, Math.round(song.timing_data.bpmSlow * 0.85)) : MIN_BPM;
  const tempoMax = song ? Math.min(MAX_BPM, Math.round(song.timing_data.bpmFull * 1.15)) : MAX_BPM;
  const stanzas = song?.lyrics_tracks.stanzasMarkdown?.trim();

  if (listError) return <p className="container mx-auto max-w-3xl px-4 py-10 text-text-muted">{listError}</p>;
  if (list && list.songs.length === 0) {
    return (
      <div className="container mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-3xl font-bold">{title}</h1>
        <p className="mt-4 rounded-xl border border-border bg-surface p-6 text-text-muted">No songs are published yet. Check back soon.</p>
      </div>
    );
  }

  return (
    <div className="sa-root">
      <div className="sa-player">
      <header className="sa-banner">
        <p className="sa-eyebrow">{title}</p>
        <h1>{song?.title ?? '\u00a0'}</h1>
        {song?.subtitle && <p className="sa-subtitle">{song.subtitle}</p>}
      </header>

      <section className="sa-toolbar" aria-label="Song and language">
        {list && list.tags.length > 0 && (
          <div className="sa-tags" role="group" aria-label="Filter by tag">
            <button type="button" aria-pressed={tag === null} className={tag === null ? 'active' : ''} onClick={() => setTag(null)}>
              All
            </button>
            {list.tags.map((t) => (
              <button key={t.id} type="button" aria-pressed={tag === t.slug} className={tag === t.slug ? 'active' : ''} onClick={() => setTag(t.slug)}>
                {t.name} <span className="sa-count">{t.count}</span>
              </button>
            ))}
          </div>
        )}
        <label className="sa-field">
          <span>Song</span>
          <select value={slug ?? ''} onChange={(ev) => setSlug(ev.target.value)} aria-label="Song">
            {visibleSongs.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        {langModes.length > 0 && (
          <div className="sa-lang" role="group" aria-label="Lyrics language">
            {langModes.map((mode) => (
              <button
                key={mode.id}
                type="button"
                aria-pressed={mode.values.join(',') === languages.join(',')}
                className={mode.values.join(',') === languages.join(',') ? 'active' : ''}
                onClick={() => setLanguages(mode.values)}
              >
                {mode.label}
              </button>
            ))}
          </div>
        )}
      </section>

      <main className="sa-stage">
        <div className="sa-viewport" ref={viewportRef}>
          <div className="sa-score">
            <canvas ref={canvasRef} className="sa-ball" aria-hidden="true" />
            <div ref={scoreRef} />
          </div>
          {!ready && !loadError && <p className="sa-loading">Loading…</p>}
          {loadError && <p role="alert" className="sa-loading">{loadError}</p>}
        </div>
        <p className="sa-hint">{playing ? 'Follow the ball and the highlighted syllable.' : 'Tap Play to start. On iPhone, the first tap unlocks sound.'}</p>
      </main>

      <section className="sa-transport" aria-label="Playback">
        <div className="sa-row">
          <button type="button" className="sa-play" onClick={onPlay} aria-label={playing ? 'Pause' : 'Play'} disabled={!song}>
            {playing ? 'Pause' : 'Play'}
          </button>
          <button type="button" className="sa-reset" onClick={onReset} aria-label="Reset to start" disabled={!song}>
            Reset
          </button>
          <div className="sa-scrub">
            <input
              ref={scrubRef}
              type="range"
              min={0}
              max={1000}
              step={1}
              defaultValue={0}
              aria-label="Seek"
              onPointerDown={() => {
                eng.current.scrubbing = true;
              }}
              onChange={(ev) => onScrubInput(Number(ev.target.value))}
              onPointerUp={(ev) => onScrubCommit(Number((ev.target as HTMLInputElement).value))}
              onKeyUp={(ev) => onScrubCommit(Number((ev.target as HTMLInputElement).value))}
            />
            <div className="sa-times">
              <span ref={timeNowRef}>0:00</span>
              <span ref={chordNowRef} className="sa-chord-now" aria-label="Current chord" />
              <span ref={timeEndRef}>0:00</span>
            </div>
          </div>
        </div>
        <div className="sa-row sa-tempo">
          <div className="sa-presets" role="group" aria-label="Speed">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                data-speed={p.id}
                aria-pressed={Math.abs(bpm - p.bpm) < 0.6}
                className={Math.abs(bpm - p.bpm) < 0.6 ? 'active' : ''}
                onClick={() => applyBpm(p.bpm)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <label className="sa-tempo-slider">
            <span>{Math.round(bpm)} bpm</span>
            <input type="range" min={tempoMin} max={tempoMax} step={1} value={Math.round(bpm)} aria-label="Tempo" onChange={(ev) => applyBpm(Number(ev.target.value))} />
          </label>
        </div>
      </section>
      </div>

      {(stanzas || song?.attribution) && (
        <details className="sa-verses">
          <summary>More verses</summary>
          {song?.attribution && !stanzas && <p className="sa-attrib">{song.attribution}</p>}
          {stanzas && <Stanzas markdown={stanzas} />}
        </details>
      )}
    </div>
  );
}
