import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

const configuredUrl = import.meta.env.VITE_SUPABASE_URL ?? "";
// A remote browser's loopback points to the viewer's own device. For the
// local stack only, use Vite's API proxy when visiting a development preview.
const supabaseUrl =
  import.meta.env.DEV &&
  typeof window !== "undefined" &&
  /^http:\/\/(127\.0\.0\.1|localhost):54321\/?$/.test(configuredUrl) &&
  !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)
    ? window.location.origin
    : configuredUrl;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? "";

export const isSupabaseConfigured = () =>
  supabaseUrl.length > 0 && supabaseAnonKey.length > 0;

/** REST endpoint + anon key, for the one request that must outlive the page. */
export const supabaseRest = { url: supabaseUrl, anonKey: supabaseAnonKey };

// createClient() throws on empty credentials, so the client is built lazily and
// App renders a setup screen when it can't be built. Without this, a missing
// .env.local is a blank white page with a stack trace in the console.
export const supabase = isSupabaseConfigured()
  ? createClient<Database>(supabaseUrl, supabaseAnonKey)
  : null;

/** Use inside code that only runs behind an authenticated route. */
export function requireSupabase() {
  if (!supabase) {
    throw new Error(
      "Supabase is not configured. Copy .env.example to .env.local and fill in " +
        "VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY."
    );
  }
  return supabase;
}

/** Postgres/PostgREST errors are objects, not Errors — normalise for the UI. */
export function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return "Something went wrong. Please try again.";
}
