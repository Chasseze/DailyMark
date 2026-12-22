/**
 * Natural-voice settings shared by the app and the read-aloud Edge Function.
 * The function speaks with Google Cloud Text-to-Speech (Chirp 3 HD) by
 * default; NATURAL_VOICES and NATURAL_LANGUAGES must stay in step with
 * supabase/functions/read-aloud/index.ts, which rejects anything else.
 */
import { chunkForSpeech } from "./speech";

export interface NaturalVoice {
  id: string;
  label: string;
  blurb: string;
}

/** Chirp 3 HD voices. Each id becomes e.g. "en-US-Chirp3-HD-Aoede". */
export const NATURAL_VOICES: NaturalVoice[] = [
  { id: "Aoede", label: "Aoede", blurb: "Female, warm and easy to follow" },
  { id: "Kore", label: "Kore", blurb: "Female, clear and bright" },
  { id: "Leda", label: "Leda", blurb: "Female, light and young" },
  { id: "Zephyr", label: "Zephyr", blurb: "Female, lively" },
  { id: "Sulafat", label: "Sulafat", blurb: "Female, calm and soft" },
  { id: "Charon", label: "Charon", blurb: "Male, deep and steady" },
  { id: "Puck", label: "Puck", blurb: "Male, upbeat" },
  { id: "Orus", label: "Orus", blurb: "Male, firm and clear" },
  { id: "Fenrir", label: "Fenrir", blurb: "Male, energetic" },
  { id: "Iapetus", label: "Iapetus", blurb: "Male, relaxed" },
];

export const DEFAULT_NATURAL_VOICE = "Aoede";

export const NATURAL_LANGUAGES = [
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
export type NaturalLanguage = (typeof NATURAL_LANGUAGES)[number];
export const DEFAULT_NATURAL_LANGUAGE: NaturalLanguage = "English";

export function isNaturalVoice(value: unknown): value is string {
  return typeof value === "string" && NATURAL_VOICES.some((v) => v.id === value);
}

export function isNaturalLanguage(value: unknown): value is NaturalLanguage {
  return typeof value === "string" && (NATURAL_LANGUAGES as readonly string[]).includes(value);
}

/** Pieces stay under 600 characters, well inside every provider's limit. */
export const NATURAL_MAX_CHUNK = 550;
/** A short first piece gets the voice going sooner while the rest is made. */
export const NATURAL_FIRST_CHUNK = 240;

/**
 * Packs whole sentences into pieces the voice service takes in one request.
 * Fewer, longer pieces sound more natural than sentence-by-sentence audio and
 * cost the same, since the service charges per character. The split is deterministic, so
 * an unchanged note always produces the same pieces and replays from storage.
 */
export function chunkForNatural(text: string): string[] {
  const sentences = chunkForSpeech(text, NATURAL_MAX_CHUNK);
  const pieces: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    const limit = pieces.length === 0 ? NATURAL_FIRST_CHUNK : NATURAL_MAX_CHUNK;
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
