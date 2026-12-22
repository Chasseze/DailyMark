// Turns one piece of a note (600 characters at most) into natural speech and
// keeps the audio in the private `note-audio` bucket. The file name is a hash
// of the provider, voice, language and exact text, so playing an unchanged
// note again is served from storage and never calls the voice service twice.
// Editing a note only regenerates the pieces whose words changed.
//
// Provider: Google Cloud Text-to-Speech, Chirp 3 HD voices, by default. The
// Qwen path is kept behind READ_ALOUD_PROVIDER=qwen in case Alibaba enables
// the model on the account.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   GOOGLE_TTS_SERVICE_ACCOUNT_JSON  preferred Google OAuth credential.
//   GOOGLE_TTS_API_KEY     legacy Google key (used only when OAuth isn't configured).
//   READ_ALOUD_PROVIDER    optional: "google" (default) or "qwen".
//   DASHSCOPE_API_KEY      required for Qwen only.
//   DASHSCOPE_BASE_URL     optional for Qwen, overrides QWEN_BASE_URL below.
//   READ_ALOUD_DAILY_CHARS optional, default 300000 characters per user per day.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createGoogleAuth, GoogleAuthError } from "./google-auth.ts";

const MAX_TEXT = 600;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const BUCKET = "note-audio";
const SIGNED_URL_SECONDS = 60 * 60;

// Keep in step with src/lib/natural-voices.ts.
const GOOGLE_VOICES = new Set([
  "Aoede", "Kore", "Leda", "Zephyr", "Sulafat",
  "Charon", "Puck", "Orus", "Fenrir", "Iapetus",
]);
const GOOGLE_DEFAULT_VOICE = "Aoede";
const GOOGLE_LOCALES: Record<string, string> = {
  Auto: "en-US", English: "en-US", French: "fr-FR", German: "de-DE",
  Italian: "it-IT", Spanish: "es-ES", Portuguese: "pt-BR", Russian: "ru-RU",
  Japanese: "ja-JP", Korean: "ko-KR", Chinese: "cmn-CN",
};

// Qwen (Alibaba Model Studio, Singapore). The shared dashscope-intl host
// refused a workspace key with AccessDenied.Unpurchased, so the workspace's
// own host is the default. Not a secret.
const QWEN_MODEL = "qwen3-tts-flash";
const QWEN_BASE_URL = "https://ws-mc2o4scc5wad1dde.ap-southeast-1.maas.aliyuncs.com";
const QWEN_VOICES = new Set([
  "Jennifer", "Aiden", "Cherry", "Serena", "Ethan", "Neil",
  "Maia", "Kai", "Andre", "Elias", "Seren",
]);
const QWEN_DEFAULT_VOICE = "Jennifer";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Cache-Control": "no-store",
};

type Provider = "google" | "qwen";

class VoiceError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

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

function providerSetting(): Provider {
  return Deno.env.get("READ_ALOUD_PROVIDER") === "qwen" ? "qwen" : "google";
}

function keyFor(provider: Provider): string | undefined {
  return provider === "qwen"
    ? Deno.env.get("DASHSCOPE_API_KEY")
    : Deno.env.get("GOOGLE_TTS_API_KEY");
}

function configured(provider: Provider): boolean {
  return Boolean(keyFor(provider) || (provider === "google" && Deno.env.get("GOOGLE_TTS_SERVICE_ACCOUNT_JSON")));
}

// Reuse short-lived access tokens within a warm Edge Function instance.
// If the OAuth secret is changed, discard the old token provider.
let googleOAuth: { json: string; headers: ReturnType<typeof createGoogleAuth> } | undefined;

async function googleHeaders(): Promise<Record<string, string>> {
  const json = Deno.env.get("GOOGLE_TTS_SERVICE_ACCOUNT_JSON");
  if (!json) {
    const key = keyFor("google");
    if (!key) throw new GoogleAuthError("The Google voice is not configured.");
    return { "X-Goog-Api-Key": key };
  }
  if (!googleOAuth || googleOAuth.json !== json) {
    googleOAuth = { json, headers: createGoogleAuth(json) };
  }
  return await googleOAuth.headers();
}

// Google: returns 24 kHz LINEAR16 audio, which comes back as a WAV file.
async function speakWithGoogle(
  text: string,
  voice: string,
  language: string,
): Promise<Uint8Array> {
  const locale = GOOGLE_LOCALES[language] ?? "en-US";
  const response = await fetch(
    "https://texttospeech.googleapis.com/v1/text:synthesize",
    {
      method: "POST",
      headers: { ...(await googleHeaders()), "Content-Type": "application/json" },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode: locale, name: `${locale}-Chirp3-HD-${voice}` },
        audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 24000 },
      }),
    },
  );
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.audioContent !== "string") {
    const status = String(result?.error?.status ?? response.status);
    // Google's own reason, for the function logs. Never the key or the text.
    console.error("google_tts_error", JSON.stringify({
      status: response.status,
      code: result?.error?.status ?? null,
      message: String(result?.error?.message ?? "").slice(0, 300),
    }));
    throw new VoiceError(
      "voice_error",
      response.status === 401 || response.status === 403
        ? `Google didn't accept the request (${status}). Check billing, Text-to-Speech API access, and service-account authorization.`
        : `Google couldn't read this part (${status}). Try again in a moment.`,
    );
  }
  return decodeBase64(result.audioContent);
}

async function speakWithQwen(
  apiKey: string,
  text: string,
  voice: string,
  language: string,
): Promise<Uint8Array> {
  const base = (Deno.env.get("DASHSCOPE_BASE_URL") || QWEN_BASE_URL)
    .replace(/\/+$/, "");
  const qwen = await fetch(
    `${base}/api/v1/services/aigc/multimodal-generation/generation`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: QWEN_MODEL,
        input: { text, voice, language_type: language },
      }),
    },
  );
  const result = await qwen.json().catch(() => null);
  if (!qwen.ok || !result?.output?.audio) {
    const code = String(result?.code ?? qwen.status).slice(0, 60);
    // Qwen's own reason, for the function logs. Never the key or the text.
    console.error("qwen_error", JSON.stringify({
      status: qwen.status,
      code: result?.code ?? null,
      message: String(result?.message ?? "").slice(0, 300),
      request_id: result?.request_id ?? null,
    }));
    throw new VoiceError(
      "voice_error",
      qwen.status === 401 || code === "InvalidApiKey"
        ? "Qwen didn't accept the API key. Check DASHSCOPE_API_KEY."
        : `Qwen couldn't read this part (${code}). Try again in a moment.`,
    );
  }
  const { url, data } = result.output.audio as { url?: string; data?: string };
  if (data) return decodeBase64(data);
  if (url && url.startsWith("https://")) {
    const file = await fetch(url);
    if (!file.ok) throw new Error("audio download failed");
    return new Uint8Array(await file.arrayBuffer());
  }
  throw new Error("no audio in response");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers });
  const reply = (body: unknown, status = 200) =>
    Response.json(body, { status, headers });
  const provider = providerSetting();
  // A plain GET says which provider is in use and whether its key is set, and
  // nothing else, so a deploy can be checked without signing in.
  if (request.method === "GET")
    return reply({ ok: true, provider, configured: configured(provider) });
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

  let text: string, voice: string, language: string;
  try {
    const body = await request.json();
    text = typeof body.text === "string" ? body.text.trim() : "";
    voice = typeof body.voice === "string" ? body.voice : "";
    language = typeof body.language === "string" ? body.language : "Auto";
  } catch {
    return reply({ error: "Invalid request" }, 400);
  }
  if (!text || text.length > MAX_TEXT || !(language in GOOGLE_LOCALES))
    return reply({ error: "Invalid request" }, 400);
  // The app offers Google's voices; an unknown name gets the provider default.
  if (provider === "google" && !GOOGLE_VOICES.has(voice))
    voice = GOOGLE_DEFAULT_VOICE;
  if (provider === "qwen" && !QWEN_VOICES.has(voice)) voice = QWEN_DEFAULT_VOICE;

  const model = provider === "qwen" ? QWEN_MODEL : "google-chirp3-hd";
  const hash = await sha256(`${model}\n${voice}\n${language}\n${text}`);
  const path = `${user.id}/${hash}.wav`;
  const storage = db.storage.from(BUCKET);

  // Already made once: replay from storage at no cost.
  const cached = await storage.createSignedUrl(path, SIGNED_URL_SECONDS);
  if (!cached.error && cached.data?.signedUrl)
    return reply({ url: cached.data.signedUrl, cached: true });

  const apiKey = keyFor(provider);
  if (!configured(provider))
    return reply({
      code: "not_configured",
      error: provider === "qwen"
        ? "Qwen voices aren't set up yet. Add the DASHSCOPE_API_KEY secret."
        : "Natural voices aren't set up yet. Configure the Google service-account secret.",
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
  try {
    audio = provider === "qwen"
      ? await speakWithQwen(apiKey!, text, voice, language)
      : await speakWithGoogle(text, voice, language);
  } catch (err) {
    if (err instanceof GoogleAuthError)
      return reply({ code: "google_auth_error", error: err.message }, 502);
    if (err instanceof VoiceError)
      return reply({ code: err.code, error: err.message }, 502);
    console.error("voice_unreachable", String(err).slice(0, 300));
    return reply({
      code: "voice_error",
      error: "Couldn't reach the voice service. Try again in a moment.",
    }, 502);
  }
  if (!audio.byteLength || audio.byteLength > MAX_AUDIO_BYTES)
    return reply({ code: "voice_error", error: "The voice service returned no audio." }, 502);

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
