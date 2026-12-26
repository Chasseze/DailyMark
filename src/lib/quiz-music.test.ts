import { describe, expect, it } from "vitest";
import { barAt, midiToHz } from "./quiz-music";

function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe("barAt", () => {
  it("keeps every note in a soft middle range", () => {
    const random = seeded(7);
    let previous: number | null = null;
    for (let i = 0; i < 64; i++) {
      const bar = barAt(i, random, previous);
      expect(bar.bass).toBeGreaterThanOrEqual(36);
      expect(bar.bass).toBeLessThanOrEqual(48);
      for (const n of bar.chord) expect(n).toBeGreaterThanOrEqual(52);
      for (const n of bar.melody) {
        expect(n).toBeGreaterThanOrEqual(64);
        expect(n).toBeLessThanOrEqual(84);
      }
      if (bar.melody.length) previous = bar.melody[bar.melody.length - 1];
    }
  });

  it("moves the melody by small steps", () => {
    const random = seeded(3);
    let previous: number | null = null;
    for (let i = 0; i < 64; i++) {
      const bar = barAt(i, random, previous);
      for (const n of bar.melody) {
        if (previous !== null) expect(Math.abs(n - previous)).toBeLessThanOrEqual(7);
        previous = n;
      }
    }
  });

  it("repeats its chord cycle every eight bars", () => {
    const random = seeded(1);
    expect(barAt(0, random, null).chord).toEqual(barAt(8, random, null).chord);
  });
});

describe("midiToHz", () => {
  it("tunes A4 to 440 Hz", () => {
    expect(midiToHz(69)).toBe(440);
    expect(Math.round(midiToHz(60))).toBe(262);
  });
});
