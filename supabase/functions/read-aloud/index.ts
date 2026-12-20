// Turns one piece of a note (600 characters at most) into natural speech with
// Qwen TTS and keeps the audio in the private `note-audio` bucket. The file
// name is a hash of the model, voice, language and exact text, so playing an
// unchanged note again is served from storage and never calls Qwen twice.
// Editing a note only regenerates the pieces whose words changed.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   DASHSCOPE_API_KEY      required. A Model Studio key from the Singapore
//                          (international) region.
//   DASHSCOPE_BASE_URL     optional, default https://dashscope-intl.aliyuncs.com
//   READ_ALOUD_DAILY_CHARS optional, default 300000 characters per user per day
//                          (about $3 at $0.10 per 10,000 characters).
import { createClient } from "npm:@supabase/supabase-js@2";

import WebSocket from "npm:ws@8.23.4";
import { OPENAI_SPEECH_MODEL, OPENAI_SPEECH_VOICE, synthesizeOpenAI } from "./openai-speech.ts";

const MODEL = "qwen3-tts-flash";
const MAX_TEXT = 600; // Qwen's per-request limit for qwen3-tts-flash.
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const BUCKET = "note-audio";
const SIGNED_URL_SECONDS = 60 * 60;

// Keep in step with src/lib/qwen-voices.ts.
const VOICES = new Set([
  "Jennifer", "Aiden", "Cherry", "Serena", "Ethan", "Neil",
  "Maia", "Kai", "Andre", "Elias", "Seren",
]);
const LANGUAGES = new Set([
  "Auto", "English", "Chinese", "French", "German", "Italian",
  "Japanese", "Korean", "Portuguese", "Russian", "Spanish",
]);

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Cache-Control": "no-store",
};

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers });
  const reply = (body: unknown, status = 200) =>
    Response.json(body, { status, headers });
  // A plain GET says whether the Qwen key is set, and nothing else, so a
  // deploy can be checked without signing in or spending anything.
  if (request.method === "GET")
    return reply({ ok: true, configured: Boolean(Deno.env.get("DASHSCOPE_API_KEY")) });
  if (request.method !== "POST")
    return reply({ error: "Method not allowed" }, 405);

  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Only signed-in users, and every file lives under their own folder.
  const jwt =
    request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
  const { data: auth } = jwt
    ? await db.auth.getUser(jwt)
    : { data: { user: null } };
  const user = auth.user;
  if (!user) return reply({ error: "Sign in to use read aloud." }, 401);

  let text: string, voice: string, language: string, provider: string;
  try {
    const body = await request.json();
    provider = body.provider === undefined ? "qwen" : body.provider;
    text = typeof body.text === "string" ? body.text.trim() : "";
    voice = typeof body.voice === "string" ? body.voice : "";
    language = typeof body.language === "string" ? body.language : "Auto";
  } catch {
    return reply({ error: "Invalid request" }, 400);
  }
  if (!text || text.length > MAX_TEXT ||
    (provider !== "openai" && provider !== "qwen") ||
    (provider === "qwen" && (!VOICES.has(voice) || !LANGUAGES.has(language))))
    return reply({ error: "Invalid request" }, 400);

  const openAI = provider === "openai";
  const hash = openAI ? await sha256(`openai-realtime-v1\n${OPENAI_SPEECH_MODEL}\n${OPENAI_SPEECH_VOICE}\n${text}`) : await sha256(`${MODEL}\n${voice}\n${language}\n${text}`);
  const path = `${user.id}/${hash}.wav`;
  const storage = db.storage.from(BUCKET);

  // Already made once: replay from storage at no cost.
  const cached = await storage.createSignedUrl(path, SIGNED_URL_SECONDS);
  if (!cached.error && cached.data?.signedUrl)
    return reply({ url: cached.data.signedUrl, cached: true });

  const apiKey = Deno.env.get(openAI ? "OPENAI_READ_ALOUD_API_KEY" : "DASHSCOPE_API_KEY");
  if (!apiKey)
    return reply({
      code: "not_configured",
      error: openAI
        ? "OpenAI voice is not set up. Choose Device voice in Settings for now."
        : "Qwen voices aren't set up yet. Add the DASHSCOPE_API_KEY secret.",
    }, 503);

  const limit = Number(Deno.env.get("READ_ALOUD_DAILY_CHARS")) || 300_000;
  const { data: allowed, error: usageError } = await db.rpc(
    "read_aloud_reserve",
    { p_user: user.id, p_characters: text.length, p_daily_limit: limit },
  );
  if (usageError)
    return reply({ error: "Read aloud isn't ready on the server yet." }, 503);
  if (!allowed)
    return reply({
      code: "daily_limit",
      error: "Today's read-aloud allowance is used up. It resets at midnight UTC.",
    }, 429);

  let audio: Uint8Array;
  if (openAI) {
    try {
      const socket = new WebSocket(`wss://api.openai.com/v1/realtime?model=${OPENAI_SPEECH_MODEL}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        handshakeTimeout: 10_000,
        maxPayload: 1024 * 1024,
      });
      audio = await synthesizeOpenAI(socket, text);
    } catch {
      return reply({
        code: "openai_error",
        error: "OpenAI could not generate audio. Check the API project's model access and billing, or use Device voice.",
      }, 502);
    }
  } else {
    const base = (Deno.env.get("DASHSCOPE_BASE_URL") ??
      "https://dashscope-intl.aliyuncs.com").replace(/\/+$/, "");
    try {
      const qwen = await fetch(
        `${base}/api/v1/services/aigc/multimodal-generation/generation`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: MODEL,
            input: { text, voice, language_type: language },
          }),
        },
      );
      const result = await qwen.json().catch(() => null);
      if (!qwen.ok || !result?.output?.audio) {
        const code = String(result?.code ?? qwen.status).slice(0, 60);
        return reply({
          code: "qwen_error",
          error: qwen.status === 401 || code === "InvalidApiKey"
            ? "Qwen didn't accept the API key. Check DASHSCOPE_API_KEY."
            : `Qwen couldn't read this part (${code}). Try again in a moment.`,
        }, 502);
      }
      const { url, data } = result.output.audio as {
        url?: string;
        data?: string;
      };
      if (data) {
        audio = decodeBase64(data);
      } else if (url && url.startsWith("https://")) {
        const file = await fetch(url);
        if (!file.ok) throw new Error("audio download failed");
        audio = new Uint8Array(await file.arrayBuffer());
      } else {
        throw new Error("no audio in response");
      }
    } catch {
      return reply({
        code: "qwen_error",
        error: "Couldn't reach Qwen. Try again in a moment.",
      }, 502);
    }
  }
  if (!audio.byteLength || audio.byteLength > MAX_AUDIO_BYTES)
    return reply({ code: "empty_audio", error: "The voice service returned no audio." }, 502);

  const saved = await storage.upload(path, audio, {
    contentType: "audio/wav",
    upsert: true,
  });
  if (saved.error)
    return reply({ error: "Couldn't save the audio. Try again." }, 500);
  const signed = await storage.createSignedUrl(path, SIGNED_URL_SECONDS);
  if (signed.error || !signed.data?.signedUrl)
    return reply({ error: "Couldn't load the audio. Try again." }, 500);
  return reply({ url: signed.data.signedUrl, cached: false });
});
