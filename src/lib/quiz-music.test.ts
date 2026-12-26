import { describe, expect, it } from "vitest";
import { FIRST_STEP, FUR_ELISE, LOOP_STEPS, midiToHz, notesAt } from "./quiz-music";

const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const name = (midi: number) => `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;

describe("Für Elise score", () => {
  it("opens with the famous E, D#, E, D#, E, B, D, C, A", () => {
    const melody: string[] = [];
    for (let step = FIRST_STEP; melody.length < 9; step++) {
      for (const n of notesAt(step)) if (n.hand === "right") melody.push(name(n.midi));
    }
    expect(melody).toEqual(["E5", "D#5", "E5", "D#5", "E5", "B4", "D5", "C5", "A4"]);
  });

  it("fits every note inside one loop", () => {
    for (const n of FUR_ELISE) {
      expect(n.step).toBeGreaterThanOrEqual(0);
      expect(n.step).toBeLessThan(LOOP_STEPS);
    }
  });

  it("keeps both hands in a soft middle range", () => {
    for (const n of FUR_ELISE) {
      if (n.hand === "left") {
        expect(n.midi).toBeGreaterThanOrEqual(40);
        expect(n.midi).toBeLessThanOrEqual(57);
      } else {
        expect(n.midi).toBeGreaterThanOrEqual(60);
        expect(n.midi).toBeLessThanOrEqual(76);
      }
    }
  });

  it("repeats every loop", () => {
    expect(notesAt(5)).toEqual(notesAt(5 + LOOP_STEPS));
  });
});

describe("midiToHz", () => {
  it("tunes A4 to 440 Hz", () => {
    expect(midiToHz(69)).toBe(440);
    expect(Math.round(midiToHz(60))).toBe(262);
  });
});
