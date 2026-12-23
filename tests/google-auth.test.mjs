import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { createGoogleAuth } from "../supabase/functions/read-aloud/google-auth.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const json = JSON.stringify({
  type: "service_account",
  project_id: "test-dailymark",
  client_email: "narrator@test-dailymark.iam.gserviceaccount.com",
  private_key_id: "test-key",
  private_key: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
  token_uri: "https://invalid.example/never-used",
});

test("signs documented claims, uses fixed Google token host, caches and refreshes bearer token", async () => {
  let count = 0;
  let now = 1_800_000_000_000;
  const headers = createGoogleAuth(json, async (url, init) => {
    count++;
    assert.equal(url, "https://oauth2.googleapis.com/token");
    assert.equal(init.method, "POST");
    assert.equal(init.body.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
    const parts = init.body.get("assertion").split(".");
    const [header, claims] = parts.slice(0, 2).map(p => JSON.parse(Buffer.from(p, "base64url")));
    assert.equal(header.alg, "RS256");
    assert.equal(header.kid, "test-key");
    assert.equal(claims.iss, "narrator@test-dailymark.iam.gserviceaccount.com");
    assert.equal(claims.aud, url);
    assert.equal(claims.scope, "https://www.googleapis.com/auth/cloud-platform");
    assert.equal(claims.iat, now / 1000);
    assert.equal(claims.exp - claims.iat, 3600);
    assert(verify("RSA-SHA256", Buffer.from(parts.slice(0, 2).join(".")), keys.publicKey, Buffer.from(parts[2], "base64url")));
    return Response.json({ access_token: "mock-token-" + count, expires_in: 3600, token_type: "Bearer" });
  }, () => now);
  const expected = { Authorization: "Bearer mock-token-1", "X-Goog-User-Project": "test-dailymark" };
  assert.deepEqual(await Promise.all([headers(), headers(), headers()]), [expected, expected, expected]);
  assert.equal(count, 1);
  now += 3_600_000;
  assert.equal((await headers()).Authorization, "Bearer mock-token-2");
  assert.equal(count, 2);
});

test("rejects bad configuration without leaking its contents or contacting Google", () => {
  assert.throws(() => createGoogleAuth('{"private_key":"do not leak"}'), { message: "The Google service-account secret is invalid." });
});

test("a rejected token request is sanitized and does not poison subsequent attempts", async () => {
  let n = 0;
  const headers = createGoogleAuth(json, async () => {
    n++;
    if (n === 1) return new Response("do not leak", { status: 403 });
    return Response.json({ access_token: "fake", expires_in: 3600, token_type: "Bearer" });
  });
  await assert.rejects(headers(), { message: "Could not obtain Google service-account access." });
  assert.equal((await headers()).Authorization, "Bearer fake");
});

test("rejects malformed token responses", async () => {
  const headers = createGoogleAuth(json, async () => Response.json({ access_token: "fake" }));
  await assert.rejects(headers(), { message: "Could not obtain Google service-account access." });
});
