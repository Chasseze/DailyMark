/**
 * Qwen TTS (qwen3-tts-flash) settings shared by the app and the read-aloud
 * Edge Function. Keep VOICES and LANGUAGES in step with
 * supabase/functions/read-aloud/index.ts, which rejects anything else.
 */
import { chunkForSpeech } from "./speech";

export interface QwenVoice {
  id: string;
  label: string;
  blurb: string;
}

/** A short list of voices that read English prose well. */
export const QWEN_VOICES: QwenVoice[] = [
  { id: "Jennifer", label: "Jennifer", blurb: "American English, warm and clear" },
  { id: "Aiden", label: "Aiden", blurb: "American English, relaxed young man" },
  { id: "Neil", label: "Neil", blurb: "Steady, like a news anchor" },
  { id: "Cherry", label: "Cherry", blurb: "Cheerful and natural" },
  { id: "Serena", label: "Serena", blurb: "Gentle and soft" },
  { id: "Ethan", label: "Ethan", blurb: "Bright and energetic" },
  { id: "Maia", label: "Maia", blurb: "Thoughtful and tender" },
  { id: "Kai", label: "Kai", blurb: "Calm and soothing" },
  { id: "Andre", label: "Andre", blurb: "Deep, steady and natural" },
  { id: "Elias", label: "Elias", blurb: "Measured, like a lecture" },
  { id: "Seren", label: "Seren", blurb: "Quiet, good for winding down" },
];

export const DEFAULT_QWEN_VOICE = "Jennifer";

export const QWEN_LANGUAGES = [
  "English",
  "Auto",
  "French",
  "German",
  "Italian",
  "Spanish",
  "Portuguese",
  "Russian",
  "Japanese",
  "Korean",
  "Chinese",
] as const;
export type QwenLanguage = (typeof QWEN_LANGUAGES)[number];
export const DEFAULT_QWEN_LANGUAGE: QwenLanguage = "English";

export function isQwenVoice(value: unknown): value is string {
  return typeof value === "string" && QWEN_VOICES.some((v) => v.id === value);
}

export function isQwenLanguage(value: unknown): value is QwenLanguage {
  return typeof value === "string" && (QWEN_LANGUAGES as readonly string[]).includes(value);
}

/** Qwen accepts 600 characters per request; leave room for joining spaces. */
export const QWEN_MAX_CHUNK = 550;
/** A short first piece gets the voice going sooner while the rest is made. */
export const QWEN_FIRST_CHUNK = 240;

/**
 * Packs whole sentences into pieces Qwen can take in one request. Fewer,
 * longer pieces sound more natural than sentence-by-sentence audio and cost
 * the same, since Qwen charges per character. The split is deterministic, so
 * an unchanged note always produces the same pieces and replays from storage.
 */
export function chunkForQwen(text: string): string[] {
  const sentences = chunkForSpeech(text, QWEN_MAX_CHUNK);
  const pieces: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    const limit = pieces.length === 0 ? QWEN_FIRST_CHUNK : QWEN_MAX_CHUNK;
    const joined = current ? `${current} ${sentence}` : sentence;
    if (current && joined.length > limit) {
      pieces.push(current);
      current = sentence;
    } else {
      current = joined;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}
