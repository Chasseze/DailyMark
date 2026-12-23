// Google service-account OAuth for a server outside Google Cloud. Every token
// and assertion stays on the server. Never forward the credential to clients.
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const encoder = new TextEncoder();

type GoogleAccount = {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  project_id: string;
};

export class GoogleAuthError extends Error {
  constructor(message = "Could not obtain Google service-account access.") {
    super(message);
  }
}

function parseAccount(json: string): GoogleAccount {
  try {
    const value = JSON.parse(json);
    if (value.type !== "service_account" ||
      typeof value.client_email !== "string" || !value.client_email ||
      typeof value.project_id !== "string" || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value.project_id) ||
      typeof value.private_key !== "string" ||
      !value.private_key.includes("-----BEGIN PRIVATE KEY-----")) {
      throw new Error();
    }
    return value;
  } catch {
    throw new GoogleAuthError("The Google service-account secret is invalid.");
  }
}

function base64url(data: Uint8Array): string {
  return btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function assertion(account: GoogleAccount, now: number): Promise<string> {
  const keyText = account.private_key
    .replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const raw = Uint8Array.from(atob(keyText), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", raw, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const iat = Math.floor(now / 1000);
  const header = { alg: "RS256", typ: "JWT", ...(account.private_key_id ? { kid: account.private_key_id } : {}) };
  const claims = { iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const unsigned = [header, claims].map((part) => base64url(encoder.encode(JSON.stringify(part)))).join(".");
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  return unsigned + "." + base64url(new Uint8Array(signature));
}

// Dependency injection allows offline tests with disposable keys and a fake
// token endpoint, never a real account or note.
export function createGoogleAuth(json: string, request: typeof fetch = fetch, clock = Date.now) {
  const account = parseAccount(json);
  let cached: { token: string; refreshAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function exchange(): Promise<string> {
    try {
      const jwt = await assertion(account, clock());
      const response = await request(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: jwt,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new GoogleAuthError();
      const result = await response.json();
      if (typeof result.access_token !== "string" || !result.access_token ||
        typeof result.expires_in !== "number" || !Number.isFinite(result.expires_in) ||
        result.expires_in <= 0 || String(result.token_type).toLowerCase() !== "bearer") {
        throw new GoogleAuthError();
      }
      const lifetime = Math.min(3600, result.expires_in) * 1000;
      cached = { token: result.access_token, refreshAt: clock() + Math.max(0, lifetime - 60_000) };
      return cached.token;
    } catch {
      // Never expose Google's response body, JWT, PEM, or access token.
      throw new GoogleAuthError();
    }
  }

  return async (): Promise<Record<string, string>> => {
    let token: string;
    if (cached && clock() < cached.refreshAt) token = cached.token;
    else {
      pending ??= exchange().finally(() => { pending = undefined; });
      token = await pending;
    }
    return { Authorization: "Bearer " + token, "X-Goog-User-Project": account.project_id };
  };
}
