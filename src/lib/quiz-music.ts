/**
 * Soft background piano for the daily quiz, made in the browser with the Web
 * Audio API. Nothing is downloaded and there is no recording to license: the
 * notes are generated here, a slow waltz in the manner of a classical
 * nocturne, from a fixed chord cycle and a gentle melody that wanders over it.
 *
 * Browsers only allow sound after a tap, so `start()` must be called from a
 * click handler the first time.
 */

/** Beats per minute; each bar holds three beats. */
export const TEMPO = 60;
/** Overall loudness, kept low so it stays in the background. */
export const MUSIC_VOLUME = 0.09;

/** MIDI note numbers. 60 is middle C. */
type Bar = { bass: number; chord: number[]; melody: number[] };

/**
 * Two-bar pairs that rock between neighbouring chords, the way a slow waltz
 * does: G major 7 and D major 7, then E minor 7 and A 7 back to D.
 */
const CHORD_CYCLE: Array<{ bass: number; chord: number[]; scale: number[] }> = [
  { bass: 43, chord: [59, 62, 66], scale: [71, 74, 76, 78, 79, 81] }, // Gmaj7
  { bass: 38, chord: [57, 61, 66], scale: [69, 73, 74, 76, 78, 81] }, // Dmaj7
  { bass: 43, chord: [59, 62, 66], scale: [71, 74, 76, 78, 79, 81] }, // Gmaj7
  { bass: 38, chord: [57, 61, 66], scale: [69, 73, 74, 76, 78, 81] }, // Dmaj7
  { bass: 40, chord: [55, 59, 62], scale: [67, 71, 74, 76, 78, 79] }, // Em7
  { bass: 45, chord: [55, 61, 64], scale: [69, 73, 76, 79, 81] },     // A7
  { bass: 43, chord: [59, 62, 66], scale: [71, 74, 78, 79, 81] },     // Gmaj7
  { bass: 38, chord: [57, 61, 66], scale: [69, 73, 74, 78, 81] },     // Dmaj7
];

/**
 * The notes for bar `index`. `random` returns a number in [0, 1); passing a
 * seeded one makes the music repeatable in tests. The melody moves by small
 * steps from `previous`, rests now and then, and stays in a mid-high range.
 */
export function barAt(
  index: number,
  random: () => number,
  previous: number | null,
): Bar {
  const step = CHORD_CYCLE[index % CHORD_CYCLE.length];
  const melody: number[] = [];
  // Every other pair of bars breathes with no melody at all.
  if (Math.floor(index / 8) % 2 === 1 && index % 8 >= 6) {
    return { bass: step.bass, chord: step.chord, melody };
  }
  let at =
    previous === null
      ? Math.floor(step.scale.length / 2)
      : nearestIndex(step.scale, previous);
  const notes = random() < 0.35 ? 2 : 1;
  for (let i = 0; i < notes; i++) {
    const move = random() < 0.5 ? -1 : 1;
    at = Math.min(step.scale.length - 1, Math.max(0, at + move));
    melody.push(step.scale[at]);
  }
  return { bass: step.bass, chord: step.chord, melody };
}

function nearestIndex(scale: number[], note: number): number {
  let best = 0;
  for (let i = 1; i < scale.length; i++) {
    if (Math.abs(scale[i] - note) < Math.abs(scale[best] - note)) best = i;
  }
  return best;
}

export function midiToHz(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

type AudioContextCtor = typeof AudioContext;

function audioContextClass(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & { webkitAudioContext?: AudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

export function isQuizMusicSupported(): boolean {
  return audioContextClass() !== null;
}

/** A small room reverb made from decaying noise, so the piano doesn't sound dry. */
function makeReverb(ctx: AudioContext): ConvolverNode {
  const seconds = 2.4;
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3);
    }
  }
  const convolver = ctx.createConvolver();
  convolver.buffer = impulse;
  return convolver;
}

export class QuizMusic {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private timer: number | null = null;
  private nextBarTime = 0;
  private barIndex = 0;
  private lastMelody: number | null = null;
  private playing = false;

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Starts or resumes the music. Call from a tap the first time. */
  start(): void {
    if (this.playing) return;
    const Ctor = audioContextClass();
    if (!Ctor) return;
    if (!this.ctx) {
      this.ctx = new Ctor();
      const master = this.ctx.createGain();
      master.gain.value = 0;
      const tone = this.ctx.createBiquadFilter();
      tone.type = "lowpass";
      tone.frequency.value = 2400;
      const reverb = makeReverb(this.ctx);
      const wet = this.ctx.createGain();
      wet.gain.value = 0.35;
      master.connect(tone);
      tone.connect(this.ctx.destination);
      tone.connect(reverb);
      reverb.connect(wet);
      wet.connect(this.ctx.destination);
      this.master = master;
    }
    const ctx = this.ctx;
    const master = this.master!;
    void ctx.resume().catch(() => {});
    this.playing = true;
    // Fade in over two seconds rather than starting abruptly.
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.linearRampToValueAtTime(MUSIC_VOLUME, now + 2);
    this.nextBarTime = now + 0.1;
    this.schedule();
    this.timer = window.setInterval(() => this.schedule(), 250);
  }

  /** Fades out and stops. Safe to call when already stopped. */
  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.linearRampToValueAtTime(0, now + 0.8);
    window.setTimeout(() => {
      if (!this.playing) void ctx.suspend().catch(() => {});
    }, 1000);
  }

  /** Releases the audio device. The instance can't be started again after. */
  dispose(): void {
    this.stop();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    if (ctx) window.setTimeout(() => void ctx.close().catch(() => {}), 1000);
  }

  /** Schedules bars a little ahead of time so playback never stutters. */
  private schedule(): void {
    const ctx = this.ctx;
    if (!ctx || !this.playing) return;
    const beat = 60 / TEMPO;
    while (this.nextBarTime < ctx.currentTime + 1.5) {
      const bar = barAt(this.barIndex, Math.random, this.lastMelody);
      const t = this.nextBarTime;
      this.note(bar.bass, t, beat * 3, 0.55);
      for (const n of bar.chord) this.note(n, t + beat, beat * 2, 0.22);
      bar.melody.forEach((n, i) => {
        this.note(n, t + i * beat * 1.5, beat * 3, 0.42);
      });
      if (bar.melody.length) this.lastMelody = bar.melody[bar.melody.length - 1];
      this.barIndex += 1;
      this.nextBarTime += beat * 3;
    }
  }

  /** One soft piano-like note: a few harmonics with a quick attack and a long fade. */
  private note(midi: number, when: number, length: number, level: number): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const freq = midiToHz(midi);
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0, when);
    envelope.gain.linearRampToValueAtTime(level, when + 0.012);
    envelope.gain.exponentialRampToValueAtTime(level * 0.35, when + 0.5);
    envelope.gain.exponentialRampToValueAtTime(0.0001, when + length + 1.2);
    envelope.connect(master);
    const partials = [
      [1, 1],
      [2, 0.35],
      [3, 0.12],
      [4, 0.05],
    ];
    for (const [multiple, amount] of partials) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      // Real piano strings run slightly sharp in their upper partials.
      osc.frequency.value = freq * multiple * (1 + 0.0004 * multiple * multiple);
      const gain = ctx.createGain();
      gain.gain.value = amount;
      osc.connect(gain);
      gain.connect(envelope);
      osc.start(when);
      osc.stop(when + length + 1.3);
    }
  }
}
