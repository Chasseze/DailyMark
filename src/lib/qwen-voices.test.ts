import { describe, expect, it } from "vitest";
import { QWEN_FIRST_CHUNK, QWEN_MAX_CHUNK, chunkForQwen, isQwenLanguage, isQwenVoice } from "./qwen-voices";

const sentence = (n: number) => `This is sentence number ${n}, which carries a little detail.`;

describe("chunkForQwen", () => {
  it("keeps a short note in one piece", () => {
    expect(chunkForQwen("Hello there. How are you?")).toEqual(["Hello there. How are you?"]);
  });

  it("packs sentences under Qwen's limit, with a short first piece", () => {
    const text = Array.from({ length: 40 }, (_, i) => sentence(i)).join(" ");
    const pieces = chunkForQwen(text);
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces[0].length).toBeLessThanOrEqual(QWEN_FIRST_CHUNK);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(QWEN_MAX_CHUNK);
    expect(pieces.join(" ")).toBe(text);
  });

  it("splits a very long sentence instead of sending it whole", () => {
    const long = "word ".repeat(400).trim();
    for (const piece of chunkForQwen(long)) expect(piece.length).toBeLessThanOrEqual(600);
  });

  it("gives the same pieces for the same text, so replays hit the cache", () => {
    const text = Array.from({ length: 12 }, (_, i) => sentence(i)).join("\n");
    expect(chunkForQwen(text)).toEqual(chunkForQwen(text));
  });

  it("returns nothing for empty text", () => {
    expect(chunkForQwen("  \n ")).toEqual([]);
  });
});

describe("voice and language guards", () => {
  it("accepts only listed values", () => {
    expect(isQwenVoice("Jennifer")).toBe(true);
    expect(isQwenVoice("Robot")).toBe(false);
    expect(isQwenLanguage("English")).toBe(true);
    expect(isQwenLanguage("Klingon")).toBe(false);
  });
});
