import { requireSupabase } from "./supabase";

/**
 * Account-backed UI prefs. Source of truth is profiles.prefs — never localStorage.
 */

import { isNotesMood, type NotesMood } from "./moods";
import type { Theme } from "./types";

export type UserPrefs = {
  version: 1;
  thoughtTopics?: Record<string, number>;
  savedSearches?: string[];
  draftRecovery?: boolean;
  theme?: Theme;
  notesMood?: NotesMood;
  focus?: boolean;
  /** Soft piano during the daily quiz. Undefined means on. */
  quizMusic?: boolean;
  speech?: {
    /** "device" uses the browser's voices; "natural" the read-aloud service. "qwen" is the older name for "natural". */
    engine?: "device" | "natural" | "qwen";
    naturalVoice?: string;
    naturalLanguage?: string;
    voiceURI?: string | null;
    rate?: number;
    pitch?: number;
  };
  reminder?: {
    enabled?: boolean;
    time?: string;
  };
};

export const DEFAULT_PREFS: UserPrefs = { version: 1 };

export function normalizePrefs(raw: unknown): UserPrefs {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PREFS };
  const o = raw as Record<string, unknown>;
  const theme =
    o.theme === "dark" || o.theme === "light" || o.theme === "system" ? o.theme : undefined;
  // Validated through isNotesMood so adding a mood cannot leave this behind.
  const notesMood = typeof o.notesMood === "string" && isNotesMood(o.notesMood)
    ? o.notesMood
    : undefined;
  const speech =
    o.speech && typeof o.speech === "object"
      ? (o.speech as UserPrefs["speech"])
      : undefined;
  const reminder =
    o.reminder && typeof o.reminder === "object"
      ? (o.reminder as UserPrefs["reminder"])
      : undefined;
  return {
    version: 1,
    thoughtTopics: o.thoughtTopics && typeof o.thoughtTopics === "object"
      ? Object.fromEntries(Object.entries(o.thoughtTopics)
          .filter(([name, value]) => name.length <= 48 && (value === 1 || value === -1))
          .slice(0, 60)) : {},
    savedSearches: Array.isArray(o.savedSearches) ? o.savedSearches.filter((q): q is string => typeof q === "string" && q.length <= 200).slice(0,20) : [],
    draftRecovery: o.draftRecovery === true,
    theme,
    notesMood,
    focus: typeof o.focus === "boolean" ? o.focus : undefined,
    quizMusic: typeof o.quizMusic === "boolean" ? o.quizMusic : undefined,
    speech,
    reminder,
  };
}

export function mergePrefs(base: UserPrefs, patch: Partial<UserPrefs>): UserPrefs {
  return {
    version: 1,
    thoughtTopics: patch.thoughtTopics ?? base.thoughtTopics,
    savedSearches: patch.savedSearches ?? base.savedSearches,
    draftRecovery: patch.draftRecovery ?? base.draftRecovery,
    theme: patch.theme ?? base.theme,
    notesMood: patch.notesMood ?? base.notesMood,
    focus: patch.focus ?? base.focus,
    quizMusic: patch.quizMusic ?? base.quizMusic,
    speech: patch.speech ? { ...base.speech, ...patch.speech } : base.speech,
    reminder: patch.reminder ? { ...base.reminder, ...patch.reminder } : base.reminder,
  };
}

/**
 * Reads the account's prefs.
 *
 * Returns null when the read FAILED, which is not the same as the row being
 * empty. Collapsing the two is how a second device wiped good settings: a
 * failed read looked like "no prefs", the provider fell back to defaults, and
 * the next patch wrote those defaults over the real row.
 */
export async function loadUserPrefs(): Promise<UserPrefs | null> {
  try {
    const db = requireSupabase();
    const { data: auth } = await db.auth.getSession();
    if (!auth.session) return { ...DEFAULT_PREFS };
    const { data, error } = await db
      .from("profiles")
      .select("prefs")
      .eq("id", auth.session.user.id)
      .maybeSingle();
    if (error) return null;
    // No row yet is a genuine empty: a new account starts on the defaults.
    if (!data) return { ...DEFAULT_PREFS };
    return normalizePrefs((data as { prefs?: unknown }).prefs);
  } catch {
    return null;
  }
}

export async function saveUserPrefs(prefs: UserPrefs): Promise<void> {
  const db = requireSupabase();
  const { data: auth } = await db.auth.getSession();
  const uid = auth.session?.user.id;
  if (!uid) return;
  const prefsJson = prefs as unknown as Record<string, unknown>;
  // Update only prefs so an upsert cannot reset streak / last_visit defaults.
  const { data, error } = await db
    .from("profiles")
    .update({ prefs: prefsJson })
    .eq("id", uid)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (data) return;
  const { error: insertError } = await db.from("profiles").insert({
    id: uid,
    prefs: prefsJson,
  });
  if (insertError) throw insertError;
}

export async function patchUserPrefs(patch: Partial<UserPrefs>): Promise<void> {
  const { error } = await requireSupabase().rpc("patch_user_prefs", {p_patch:patch});
  if(error)throw error;
}
