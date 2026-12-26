/**
 * Soft background piano for the daily quiz, made in the browser with the Web
 * Audio API. Nothing is downloaded and there is no recording to license: the
 * notes of Beethoven's Für Elise (WoO 59, public domain) are written out
 * below and played slowly and quietly, looping its opening section.
 *
 * Browsers only allow sound after a tap, so `start()` must be called from a
 * click handler the first time.
 */

/** Seconds per sixteenth note: slower than usual, so it stays calm. */
export const STEP_SECONDS = 0.3;
/** Overall loudness, kept low so it stays in the background. */
export const MUSIC_VOLUME = 0.09;

/** One note of the score. Times are in sixteenth notes; pitches are MIDI (60 = middle C). */
export interface ScoreNote {
  step: number;
  midi: number;
  steps: number;
  hand: "right" | "left";
}

const R = (step: number, midi: number, steps = 1): ScoreNote => ({ step, midi, steps, hand: "right" });
const L = (step: number, midi: number, steps = 1): ScoreNote => ({ step, midi, steps, hand: "left" });

/**
 * Für Elise, bars 1 to 8 in 3/8 (six sixteenths a bar), with the E–D♯ pickup
 * at the end of bar 8 leading back into bar 1, so it loops seamlessly.
 */
export const FUR_ELISE: ScoreNote[] = [
  // Bar 1
  R(0, 76), R(1, 75), R(2, 76), R(3, 71), R(4, 74), R(5, 72),
  // Bar 2: A minor
  R(6, 69, 2), L(6, 45), L(7, 52), L(8, 57), R(9, 60), R(10, 64), R(11, 69),
  // Bar 3: E major
  R(12, 71, 2), L(12, 40), L(13, 52), L(14, 56), R(15, 64), R(16, 68), R(17, 71),
  // Bar 4: A minor
  R(18, 72, 2), L(18, 45), L(19, 52), L(20, 57), R(21, 64), R(22, 76), R(23, 75),
  // Bar 5
  R(24, 76), R(25, 75), R(26, 76), R(27, 71), R(28, 74), R(29, 72),
  // Bar 6: A minor
  R(30, 69, 2), L(30, 45), L(31, 52), L(32, 57), R(33, 60), R(34, 64), R(35, 69),
  // Bar 7: E major
  R(36, 71, 2), L(36, 40), L(37, 52), L(38, 56), R(39, 64), R(40, 72), R(41, 71),
  // Bar 8: A minor, then the pickup back to bar 1
  R(42, 69, 3), L(42, 45), L(43, 52), L(44, 57), R(46, 76), R(47, 75),
];

/** Length of one pass through the score, in sixteenths. */
export const LOOP_STEPS = 48;
/** Start on the pickup, the way the piece begins. */
export const FIRST_STEP = 46;

/** The notes that start on `step`, counting from the start of playback. */
export function notesAt(step: number): ScoreNote[] {
  const at = ((step % LOOP_STEPS) + LOOP_STEPS) % LOOP_STEPS;
  return FUR_ELISE.filter((n) => n.step === at);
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
  private nextStepTime = 0;
  private stepIndex = FIRST_STEP;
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
    this.nextStepTime = now + 0.1;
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

  /** Schedules notes a little ahead of time so playback never stutters. */
  private schedule(): void {
    const ctx = this.ctx;
    if (!ctx || !this.playing) return;
    while (this.nextStepTime < ctx.currentTime + 1.5) {
      for (const n of notesAt(this.stepIndex)) {
        this.note(
          n.midi,
          this.nextStepTime,
          n.steps * STEP_SECONDS,
          n.hand === "right" ? 0.42 : 0.24,
        );
      }
      this.stepIndex += 1;
      this.nextStepTime += STEP_SECONDS;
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
