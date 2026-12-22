import { describe, expect, it } from "vitest";
import { NATURAL_FIRST_CHUNK, NATURAL_MAX_CHUNK, chunkForNatural, isNaturalLanguage, isNaturalVoice } from "./natural-voices";

const sentence = (n: number) => `This is sentence number ${n}, which carries a little detail.`;

describe("chunkForNatural", () => {
  it("keeps a short note in one piece", () => {
    expect(chunkForNatural("Hello there. How are you?")).toEqual(["Hello there. How are you?"]);
  });

  it("packs sentences under the service's limit, with a short first piece", () => {
    const text = Array.from({ length: 40 }, (_, i) => sentence(i)).join(" ");
    const pieces = chunkForNatural(text);
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces[0].length).toBeLessThanOrEqual(NATURAL_FIRST_CHUNK);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(NATURAL_MAX_CHUNK);
    expect(pieces.join(" ")).toBe(text);
  });

  it("splits a very long sentence instead of sending it whole", () => {
    const long = "word ".repeat(400).trim();
    for (const piece of chunkForNatural(long)) expect(piece.length).toBeLessThanOrEqual(600);
  });

  it("gives the same pieces for the same text, so replays hit the cache", () => {
    const text = Array.from({ length: 12 }, (_, i) => sentence(i)).join("\n");
    expect(chunkForNatural(text)).toEqual(chunkForNatural(text));
  });

  it("returns nothing for empty text", () => {
    expect(chunkForNatural("  \n ")).toEqual([]);
  });
});

describe("voice and language guards", () => {
  it("accepts only listed values", () => {
    expect(isNaturalVoice("Aoede")).toBe(true);
    expect(isNaturalVoice("Robot")).toBe(false);
    expect(isNaturalLanguage("English")).toBe(true);
    expect(isNaturalLanguage("Klingon")).toBe(false);
  });
});
