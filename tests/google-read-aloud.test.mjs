import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = new Map([
  ["SUPABASE_URL", "https://test.invalid"],
  ["SUPABASE_SERVICE_ROLE_KEY", "fake"],
  ["GOOGLE_TTS_API_KEY", "legacy-test-key"],
  ["GOOGLE_TTS_SERVICE_ACCOUNT_JSON", JSON.stringify({
    type: "service_account", project_id: "test-dailymark",
    client_email: "narrator@test-dailymark.iam.gserviceaccount.com",
    private_key: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
  })],
]);
const stored = new Map();
let handler;
globalThis.Deno = {
  env: { get: (key) => env.get(key) },
  serve: (fn) => { handler = fn; },
};

globalThis.mockDb = {
  auth: { getUser: async () => ({ data: { user: { id: "fictional-user" } } }) },
  rpc: async () => ({ data: true }),
  storage: { from: () => ({
    createSignedUrl: async (path) => stored.has(path)
      ? { data: { signedUrl: "https://test.invalid/" + path } }
      : { error: true },
    upload: async (path, bytes) => { stored.set(path, bytes); return {}; },
  }) },
};
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "npm:@supabase/supabase-js@2") {
      return { url: "data:text/javascript,export const createClient=()=>globalThis.mockDb", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const calls = [];
let rejectToken = false;
globalThis.fetch = async (url, init) => {
  calls.push({ url, init });
  if (url === "https://oauth2.googleapis.com/token") {
    if (rejectToken) return new Response("secret upstream error", { status: 403 });
    return Response.json({ access_token: "mock-google-token", token_type: "Bearer", expires_in: 3600 });
  }
  assert.equal(url, "https://texttospeech.googleapis.com/v1/text:synthesize");
  const body = JSON.parse(init.body);
  assert.equal(body.voice.name, "en-US-Chirp3-HD-Aoede");
  assert.equal(body.audioConfig.audioEncoding, "LINEAR16");
  return Response.json({ audioContent: Buffer.from("RIFFtest").toString("base64") });
};
await import("../supabase/functions/read-aloud/index.ts");
hooks.deregister();

function request(text) {
  return new Request("https://test.invalid/read-aloud", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer fake-app-user" },
    body: JSON.stringify({ text, voice: "Aoede", language: "English" }),
  });
}

test("OAuth option uses a Google bearer token; stored audio replays without another provider request", async () => {
  const response = await handler(request("A fictional OAuth sample."));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.cached, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.headers.Authorization, "Bearer mock-google-token");
  assert.equal(calls[1].init.headers["X-Goog-User-Project"], "test-dailymark");
  assert.equal(calls[1].init.headers["X-Goog-Api-Key"], undefined);
  const replay = await (await handler(request("A fictional OAuth sample."))).json();
  assert.equal(replay.cached, true);
  assert.equal(calls.length, 2);
});

test("legacy API key still works when no OAuth secret is configured", async () => {
  const prev = calls.length;
  env.delete("GOOGLE_TTS_SERVICE_ACCOUNT_JSON");
  const response = await handler(request("A different fictional sample."));
  assert.equal(response.status, 200);
  assert.equal(calls.length, prev + 1);
  assert.equal(calls.at(-1).init.headers["X-Goog-Api-Key"], "legacy-test-key");
  assert.equal(calls.at(-1).init.headers.Authorization, undefined);
});

test("OAuth rejection does not fall back to the API key or store audio", async () => {
  const prev = calls.length;
  const storageCount = stored.size;
  const newKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  env.set("GOOGLE_TTS_SERVICE_ACCOUNT_JSON", JSON.stringify({
    type: "service_account", project_id: "test-dailymark",
    client_email: "narrator@test-dailymark.iam.gserviceaccount.com",
    private_key: newKeys.privateKey.export({ type: "pkcs8", format: "pem" }),
  }));
  rejectToken = true;
  const response = await handler(request("A fictional rejected sample."));
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.code, "google_auth_error");
  assert(!body.error.includes("secret upstream error"));
  assert.equal(calls.length, prev + 1);
  assert.equal(stored.size, storageCount);
});
