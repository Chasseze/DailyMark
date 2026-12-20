/**
 * Fetches natural-voice audio for one piece of text from the read-aloud Edge
 * Function. The function caches every piece in storage, so asking again for
 * the same words and voice costs nothing; this module also remembers the
 * signed URLs for the session so a replay doesn't even make a request.
 */
import { requireSupabase } from "./supabase";

export const OPENAI_READ_ALOUD = import.meta.env.VITE_ENABLE_OPENAI_READ_ALOUD === "true";

export interface CloudSpeechRequest {
  provider: "qwen" | "openai";
  text: string;
  voice: string;
  language: string;
}

export class CloudSpeechError extends Error {
  code: string;
  constructor(message: string, code = "error") {
    super(message);
    this.code = code;
  }
}

/** Signed URLs last an hour; reuse them for a little less than that. */
const URL_TTL_MS = 50 * 60 * 1000;
const urls = new Map<string, { url: string; at: number }>();

const keyOf = (r: CloudSpeechRequest) => `${r.provider}\n${r.voice}\n${r.language}\n${r.text}`;

export async function fetchSpeechUrl(request: CloudSpeechRequest): Promise<string> {
  const key = keyOf(request);
  const hit = urls.get(key);
  if (hit && Date.now() - hit.at < URL_TTL_MS) return hit.url;

  const db = requireSupabase();
  const { data, error } = await db.functions.invoke<{ url?: string }>("read-aloud", {
    body: request,
  });

  if (error) {
    let message = "Couldn't load the voice. Check your connection and try again.";
    let code = "error";
    // FunctionsHttpError carries the function's own JSON reply.
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      const body = await context.json().catch(() => null);
      if (body && typeof body.error === "string") message = body.error;
      if (body && typeof body.code === "string") code = body.code;
      else if (context.status === 404) {
        message = "Cloud read-aloud isn't deployed yet. Switch to Device voice in Settings.";
        code = "not_deployed";
      }
    }
    throw new CloudSpeechError(message, code);
  }
  if (!data?.url) throw new CloudSpeechError("The voice came back empty. Try again.");

  urls.set(key, { url: data.url, at: Date.now() });
  return data.url;
}

/** A twentieth of a second of silence, played inside the tap to unlock audio on iOS. */
export const SILENT_WAV =
  "data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YSADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";
