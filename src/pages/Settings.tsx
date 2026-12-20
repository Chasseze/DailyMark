import PushSettings from "../components/PushSettings";
import PerformanceSettings from "../components/PerformanceSettings";
import { clearDrafts } from "../lib/drafts";
import { exportBackup, parseBackup } from "../lib/backup";
import { requireSupabase } from "../lib/supabase";
import SharingSettings from "../components/SharingSettings";
import { useMemo, useRef, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { useTheme } from "../context/theme-context";
import { useMood } from "../context/mood-context";
import { useNotes } from "../context/notes-context";
import { useAuth } from "../context/auth-context";
import { useSpeechControls } from "../context/speech-context";
import { OPENAI_READ_ALOUD } from "../lib/cloud-speech";
import { QWEN_LANGUAGES, QWEN_VOICES } from "../lib/qwen-voices";
import { useStreak } from "../hooks/useStreak";
import { buildWeeklyReviewMarkdown } from "../lib/weekly-review";
import {
  PITCH_MAX,
  PITCH_MIN,
  RATE_MAX,
  RATE_MIN,
  RATE_STEP,
  describeLanguage,
  normalizeLang,
  voiceLanguages,
  voicesForLanguage,
} from "../lib/speech";
import { NOTES_MOODS } from "../lib/moods";
import {
  downloadText,
  noteToMarkdown,
  parseImportedMarkdown,
  safeFilename,
} from "../lib/notes-io";
import {
  DEFAULT_REMINDER,
  ensureNotificationPermission,
  type ReminderPrefs,
} from "../lib/reminders";
import { usePrefs } from "../context/prefs-context";
import { errorMessage } from "../lib/supabase";
import type { Theme } from "../lib/types";

const SAMPLE =
  "This is how DailyMark will sound when it reads your notes aloud.";
const APP_VERSION = "2.0.0";

function reminderFromPrefs(
  reminder: { enabled?: boolean; time?: string } | undefined,
): ReminderPrefs | null {
  if (!reminder) return null;
  return {
    enabled: Boolean(reminder.enabled),
    time:
      typeof reminder.time === "string" && /^\d{2}:\d{2}$/.test(reminder.time)
        ? reminder.time
        : DEFAULT_REMINDER.time,
  };
}

export default function Settings() {
  const navigate = useNavigate();
  const { theme, resolved, setTheme, toggle } = useTheme();
  const { mood, setMood } = useMood();
  const {
    notes,
    trash,
    notebooks,
    addNote,
    ensureNote,
    inboxId,
    dueNotes,
    refresh,
  } = useNotes();
  const { user, signOut } = useAuth();
  const { prefs, patchPrefs } = usePrefs();
  const { streak } = useStreak();
  const speech = useSpeechControls();
  const [signingOut, setSigningOut] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [ioBusy, setIoBusy] = useState(false);
  const [ioMessage, setIoMessage] = useState<string | null>(null);
  const [ioError, setIoError] = useState<string | null>(null);
  // Read straight off the account row — PrefsProvider already mirrors it into
  // the reminder module on load and on every patch, so a local copy here would
  // only be a second thing to keep in step.
  const reminder = useMemo(
    () => reminderFromPrefs(prefs.reminder) ?? DEFAULT_REMINDER,
    [prefs.reminder],
  );
  const importRef = useRef<HTMLInputElement>(null);

  const applyReminder = (next: ReminderPrefs) => {
    void patchPrefs({ reminder: next });
  };

  const locale =
    typeof navigator !== "undefined" ? navigator.language : "en-US";
  const languages = useMemo(
    () => voiceLanguages(speech.voices, locale),
    [speech.voices, locale],
  );

  // Voices are picked language-first: a phone exposes a dozen, a Linux box with
  // espeak-ng exposes thousands, and one flat list is unusable at that size.
  const [pickedLang, setPickedLang] = useState<string | null>(null);
  const chosenVoice = speech.prefs.voiceURI
    ? speech.voices.find((voice) => voice.voiceURI === speech.prefs.voiceURI)
    : undefined;
  const language = chosenVoice
    ? normalizeLang(chosenVoice.lang)
    : (pickedLang ?? languages[0] ?? "");
  const langVoices = useMemo(
    () => voicesForLanguage(speech.voices, language),
    [speech.voices, language],
  );

  const selectLanguage = (next: string) => {
    setPickedLang(next);
    // Landing on "System default" after choosing a language would ignore it, so
    // the first voice of that language is selected instead.
    speech.setVoiceURI(
      voicesForLanguage(speech.voices, next)[0]?.voiceURI ?? null,
    );
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      // The auth listener clears the session, which sends RequireAuth to
      // /login and unmounts NotesProvider along with its data.
      await signOut();
    } finally {
      setSigningOut(false);
    }
  };

  const exportAll = async () => {
    setIoBusy(true);
    setIoError(null);
    setIoMessage(null);
    try {
      const backup = await exportBackup(setIoMessage);
      downloadText(
        `dailymark-backup-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(backup),
        "application/json",
      );
      setIoMessage(
        `Exported ${backup.notes.length} notes, including Trash, and ${backup.notebooks.length} notebooks. Attachments remain linked to this account.`,
      );
    } catch (err) {
      setIoError(errorMessage(err));
    } finally {
      setIoBusy(false);
    }
  };

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setIoBusy(true);
    setIoError(null);
    setIoMessage(null);
    let count = 0;
    try {
      for (const file of [...files]) {
        if (file.size > 100 * 1024 * 1024)
          throw new Error("Import files must be smaller than 100 MB.");
        const raw = await file.text();
        if (file.name.toLowerCase().endsWith(".json")) {
          const backup = parseBackup(raw);
          setIoMessage("Restoring backup as new notes…");
          const { data, error } = await requireSupabase().rpc(
            "restore_backup",
            { p_backup: backup },
          );
          if (error) throw error;
          count += data;
          continue;
        }
        const fallback = file.name.replace(/\.md$/i, "") || "Imported note";
        const parsed = parseImportedMarkdown(raw, fallback);
        await addNote({
          title: parsed.title,
          content: parsed.content,
          notebook_id: null,
          is_pinned: false,
          tags: parsed.tags,
        });
        count += 1;
      }
      await refresh();
      setIoMessage(`Imported ${count} note${count === 1 ? "" : "s"}.`);
    } catch (err) {
      setIoError(errorMessage(err));
    } finally {
      setIoBusy(false);
    }
  };

  const toggleReminder = async (enabled: boolean) => {
    if (enabled) {
      const permission = await ensureNotificationPermission();
      if (permission !== "granted") {
        setIoError("Notifications are blocked in this browser.");
        applyReminder({ ...reminder, enabled: false });
        return;
      }
    }
    applyReminder({ ...reminder, enabled });
  };

  return (
    <div className="animate-in mx-auto max-w-5xl px-4 pt-6">
      <h1 className="page-title mb-6 text-ink">Settings</h1>
      {/* Two balanced columns on a wide screen instead of one long scroll;
          each card stays whole. Phones and tablets keep the single column. */}
      <div className="xl:columns-2 xl:gap-4 [&>*]:break-inside-avoid">
      <SharingSettings />
      <PerformanceSettings />
      <PushSettings />
      <section className="feature-panel glass mb-4 rounded-2xl p-4">
        <h2>Draft recovery</h2>
        <p className="my-2 text-sm text-muted">
          Optional copies of unsaved writing on this device. Copies are cleared
          on sign-out and never sync automatically. Avoid enabling on shared
          devices.
        </p>
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="size-4 cursor-pointer accent-accent"
            checked={prefs.draftRecovery ?? false}
            onChange={(e) => {
              const enabled = e.target.checked;
              if (!enabled) clearDrafts();
              void patchPrefs({ draftRecovery: enabled });
            }}
          />
          Keep recovery copies
        </label>
      </section>

      <div className="glass mb-4 rounded-2xl p-4">
        <h2 className="mb-3 text-sm font-semibold text-ink-soft">Account</h2>
        <p className="truncate text-sm text-ink">{user?.email}</p>
        <p className="mt-0.5 text-xs text-muted">
          Notes sync to Supabase and follow you across devices.
        </p>
        <button
          onClick={handleSignOut}
          disabled={signingOut}
          className="mt-3 w-full rounded-xl bg-surface px-4 py-2.5 text-sm font-medium text-ink-soft transition-colors hover:bg-danger-soft hover:text-danger disabled:opacity-50"
        >
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>

      <div className="glass mb-4 rounded-2xl p-4">
        <h2 className="mb-3 text-sm font-semibold text-ink-soft">Appearance</h2>
        <div className="flex gap-2">
          {(["dark", "light", "system"] as Theme[]).map((t) => (
            <button
              key={t}
              onClick={() => setTheme(t)}
              className={
                "flex-1 rounded-xl px-4 py-3 text-sm font-medium capitalize transition-all " +
                (theme === t
                  ? "bg-accent-soft text-accent-ink"
                  : "bg-surface text-muted hover:text-ink-soft")
              }
            >
              {t}
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between">
          <span className="text-xs text-muted">Quick toggle</span>
          <button
            aria-label="Toggle light and dark theme"
            onClick={toggle}
            className="relative h-7 w-12 rounded-full bg-surface-3 transition-colors"
          >
            <div
              className={
                "absolute top-0.5 h-6 w-6 rounded-full bg-ink shadow transition-all " +
                (resolved === "dark"
                  ? "left-0.5"
                  : "left-[calc(100%-1.625rem)]")
              }
            />
          </button>
        </div>

        <h3 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wider text-muted">
          Notes mood
        </h3>
        <p className="mb-2 text-xs leading-relaxed text-muted">
          Compare three palette directions — amber accent and glass stay in all
          of them.
        </p>
        <div className="space-y-2">
          {NOTES_MOODS.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setMood(option.id)}
              className={
                "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors " +
                (mood === option.id
                  ? "bg-accent-soft text-accent-ink"
                  : "bg-surface text-muted hover:text-ink-soft")
              }
            >
              <span
                className="h-8 w-8 shrink-0 rounded-lg shadow-inner ring-1 ring-line-strong"
                style={{ backgroundColor: option.swatch }}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-ink">
                  {option.label}
                </span>
                <span className="block text-xs text-muted">{option.blurb}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="glass mb-4 rounded-2xl p-4">
        <h2 className="mb-1 text-sm font-semibold text-ink-soft">Read aloud</h2>
        {speech.cloudAvailable && (
          <div className="mb-3 mt-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Read aloud voice type">
            {(
              [
                { id: "qwen", label: "Natural voice", blurb: "Qwen, saved for free replays" },
                { id: "device", label: "Device voice", blurb: "Free, stays on this device" },
                ...(OPENAI_READ_ALOUD ? [{ id: "openai", label: "Natural voice (OpenAI)", blurb: "AI-generated · usage billed to the app" } as const] : []),
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={speech.prefs.engine === option.id}
                onClick={() => speech.setEngine(option.id)}
                className={
                  "rounded-xl border px-3 py-2 text-left transition-colors " +
                  (speech.prefs.engine === option.id
                    ? "border-accent/50 bg-accent-soft"
                    : "border-line bg-surface hover:bg-surface-2")
                }
              >
                <span className="block text-sm font-medium text-ink">{option.label}</span>
                <span className="block text-xs text-muted">{option.blurb}</span>
              </button>
            ))}
          </div>
        )}
        {speech.prefs.engine !== "device" ? (
          <>
            <p className="mb-3 text-xs text-muted">
              {speech.prefs.engine === "openai"
                ? "OpenAI generates this AI voice from the text you choose to play. Audio is saved privately for replay."
                : "Qwen generates this AI voice from the text you choose to play. Audio is saved privately for replay."}
            </p>
            {speech.prefs.engine === "qwen" && <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <label className="block text-xs text-muted" htmlFor="qwen-voice">
                  Voice
                </label>
                <select
                  id="qwen-voice"
                  value={speech.prefs.qwenVoice}
                  onChange={(e) => speech.setQwenVoice(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-ink-soft focus:border-accent/50 focus:outline-none"
                >
                  {QWEN_VOICES.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.label}: {voice.blurb}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-32 shrink-0">
                <label className="block text-xs text-muted" htmlFor="qwen-language">
                  Language
                </label>
                <select
                  id="qwen-language"
                  value={speech.prefs.qwenLanguage}
                  onChange={(e) => speech.setQwenLanguage(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-ink-soft focus:border-accent/50 focus:outline-none"
                >
                  {QWEN_LANGUAGES.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag === "Auto" ? "Detect" : tag}
                    </option>
                  ))}
                </select>
              </div>
            </div>}

            <div className="mt-3 flex items-center justify-between text-xs text-muted">
              <label htmlFor="qwen-rate">Speed</label>
              <span className="text-accent-ink">{speech.prefs.rate.toFixed(2)}×</span>
            </div>
            <input
              id="qwen-rate"
              type="range"
              min={RATE_MIN}
              max={RATE_MAX}
              step={RATE_STEP}
              value={speech.prefs.rate}
              onChange={(e) => speech.setRate(Number(e.target.value))}
              className="speech-slider mt-1 w-full"
            />

            <button
              type="button"
              onClick={() =>
                speech.speak({
                  id: "settings-sample",
                  label: "Voice preview",
                  text: SAMPLE,
                  markdown: false,
                })
              }
              className="mt-4 w-full rounded-xl bg-surface px-4 py-2.5 text-sm font-medium text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent"
            >
              Hear a sample
            </button>
          </>
        ) : !speech.deviceSupported ? (
          <p className="text-xs leading-relaxed text-muted">
            This browser has no speech synthesis, so the listen buttons are
            hidden. Chrome, Edge and Safari can read notes aloud.
          </p>
        ) : (
          <>
            <p className="mb-3 text-xs text-muted">
              Notes are spoken by your device — no audio leaves the browser.
            </p>

            {speech.voices.length === 0 ? (
              <p className="text-xs text-muted">
                No voices are installed on this device yet — the system default
                is used.
              </p>
            ) : (
              <div className="flex gap-2">
                <div className="min-w-0 flex-1">
                  <label
                    className="block text-xs text-muted"
                    htmlFor="speech-language"
                  >
                    Language
                  </label>
                  <select
                    id="speech-language"
                    value={language}
                    onChange={(e) => selectLanguage(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-ink-soft focus:border-accent/50 focus:outline-none"
                  >
                    {languages.map((tag) => (
                      <option key={tag} value={tag}>
                        {describeLanguage(tag)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 flex-1">
                  <label
                    className="block text-xs text-muted"
                    htmlFor="speech-voice"
                  >
                    Voice
                  </label>
                  <select
                    id="speech-voice"
                    value={speech.prefs.voiceURI ?? ""}
                    onChange={(e) => speech.setVoiceURI(e.target.value || null)}
                    className="mt-1 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-ink-soft focus:border-accent/50 focus:outline-none"
                  >
                    <option value="">System default</option>
                    {langVoices.map((voice) => (
                      <option key={voice.voiceURI} value={voice.voiceURI}>
                        {voice.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="mt-3 flex items-center justify-between text-xs text-muted">
              <label htmlFor="rate">Speed</label>
              <span className="text-accent-ink">
                {speech.prefs.rate.toFixed(2)}×
              </span>
            </div>
            <input
              id="rate"
              type="range"
              min={RATE_MIN}
              max={RATE_MAX}
              step={RATE_STEP}
              value={speech.prefs.rate}
              onChange={(e) => speech.setRate(Number(e.target.value))}
              className="speech-slider mt-1 w-full"
            />

            <div className="mt-3 flex items-center justify-between text-xs text-muted">
              <label htmlFor="pitch">Pitch</label>
              <span className="text-accent-ink">
                {speech.prefs.pitch.toFixed(2)}
              </span>
            </div>
            <input
              id="pitch"
              type="range"
              min={PITCH_MIN}
              max={PITCH_MAX}
              step={0.05}
              value={speech.prefs.pitch}
              onChange={(e) => speech.setPitch(Number(e.target.value))}
              className="speech-slider mt-1 w-full"
            />

            <button
              type="button"
              onClick={() =>
                speech.speak({
                  id: "settings-sample",
                  label: "Voice preview",
                  text: SAMPLE,
                  markdown: false,
                })
              }
              className="mt-4 w-full rounded-xl bg-surface px-4 py-2.5 text-sm font-medium text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent"
            >
              Hear a sample
            </button>
          </>
        )}
      </div>

      <div className="glass mb-4 rounded-2xl p-4">
        <h2 className="mb-3 text-sm font-semibold text-ink-soft">Stats</h2>
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-xl bg-surface p-3">
            <p className="note-title text-3xl text-ink">{notes.length}</p>
            <p className="mt-1 text-xs text-muted">Notes</p>
          </div>
          <div className="rounded-xl bg-surface p-3">
            <p className="note-title text-3xl text-ink">{notebooks.length}</p>
            <p className="mt-1 text-xs text-muted">Notebooks</p>
          </div>
          <div className="rounded-xl bg-surface p-3">
            <p className="note-title text-3xl text-ink">{streak ?? "–"}</p>
            <p className="mt-1 text-xs text-muted">Day streak</p>
          </div>
        </div>
        {trash.length > 0 && (
          <p className="mt-3 text-xs text-muted">
            {trash.length} note{trash.length === 1 ? "" : "s"} in Trash
          </p>
        )}
        {dueNotes.length > 0 && (
          <p className="mt-2 text-xs text-accent-ink">
            {dueNotes.length} note{dueNotes.length === 1 ? "" : "s"} waiting for
            a revisit
          </p>
        )}
        <button
          type="button"
          disabled={reviewBusy}
          onClick={() => {
            void (async () => {
              setReviewBusy(true);
              setIoError(null);
              try {
                const draft = buildWeeklyReviewMarkdown({ notes, streak });
                const note = await addNote({
                  title: draft.title,
                  content: draft.content,
                  notebook_id: inboxId,
                  is_pinned: false,
                  tags: ["weekly-review"],
                });
                navigate("/notes/" + note.id + "/edit");
              } catch (err) {
                setIoError(errorMessage(err));
              } finally {
                setReviewBusy(false);
              }
            })();
          }}
          className="mt-4 w-full rounded-xl bg-surface px-4 py-2.5 text-sm font-medium text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent disabled:opacity-50"
        >
          {reviewBusy ? "Opening review…" : "Start weekly review"}
        </button>
      </div>

      <div className="glass mb-4 rounded-2xl p-4">
        <h2 className="mb-1 text-sm font-semibold text-ink-soft">
          Export &amp; import
        </h2>
        <p className="mb-3 text-xs text-muted">
          Back up notes, notebooks, tags, and Trash as JSON. Restore creates new
          copies. Image attachments remain linked to this account; Markdown
          import and single-note export are also available.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            onClick={() => void exportAll()}
            disabled={ioBusy || notes.length === 0}
            className="flex-1 rounded-xl bg-surface px-4 py-2.5 text-sm font-medium text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent disabled:opacity-50"
          >
            Export backup
          </button>
          <button
            type="button"
            onClick={() => importRef.current?.click()}
            disabled={ioBusy}
            className="flex-1 rounded-xl bg-surface px-4 py-2.5 text-sm font-medium text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent disabled:opacity-50"
          >
            Import Markdown or backup
          </button>
        </div>
        <input
          ref={importRef}
          type="file"
          accept=".md,.json,text/markdown,text/plain,application/json"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = e.target.files;
            e.target.value = "";
            void importFiles(files);
          }}
        />
        {notes[0] && (
          <button
            type="button"
            onClick={async () => {
              const full = notes[0].bodyLoaded
                ? notes[0]
                : await ensureNote(notes[0].id);
              if (!full) return;
              downloadText(safeFilename(full.title), noteToMarkdown(full));
            }}
            className="mt-2 text-xs text-muted hover:text-accent"
          >
            Or export the newest note only
          </button>
        )}
        {ioMessage && (
          <p className="mt-2 text-xs text-accent-ink">{ioMessage}</p>
        )}
        {ioError && <p className="mt-2 text-xs text-danger">{ioError}</p>}
      </div>

      <div className="glass mb-4 rounded-2xl p-4">
        <h2 className="mb-1 text-sm font-semibold text-ink-soft">
          Daily reminder
        </h2>
        <p className="mb-3 text-xs text-muted">
          Reminders require DailyMark to stay open on this device. Browser
          background limits may delay delivery. Settings sync with your account.
        </p>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="reminder-enabled" className="text-sm text-ink-soft">
            Enable reminder
          </label>
          <button
            id="reminder-enabled"
            type="button"
            role="switch"
            aria-checked={reminder.enabled}
            onClick={() => void toggleReminder(!reminder.enabled)}
            className={
              "relative h-7 w-12 rounded-full transition-colors " +
              (reminder.enabled ? "bg-accent" : "bg-surface-3")
            }
          >
            <div
              className={
                "absolute top-0.5 h-6 w-6 rounded-full bg-ink shadow transition-all " +
                (reminder.enabled ? "left-[calc(100%-1.625rem)]" : "left-0.5")
              }
            />
          </button>
        </div>
        <label
          htmlFor="reminder-time"
          className="mt-3 block text-xs text-muted"
        >
          Time
        </label>
        <input
          id="reminder-time"
          type="time"
          value={reminder.time}
          onChange={(e) =>
            applyReminder({
              ...reminder,
              time: e.target.value || DEFAULT_REMINDER.time,
            })
          }
          disabled={!reminder.enabled}
          className="mt-1 rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-ink-soft focus:border-accent/50 focus:outline-none disabled:opacity-40"
        />
      </div>

      <div className="glass mb-4 rounded-2xl p-4">
        <h2 className="mb-1 text-sm font-semibold text-ink-soft">
          This device
        </h2>
        <p className="text-xs leading-relaxed text-muted">
          Your account is the source of truth. Unsaved writing stays in the
          editor; optional recovery copies are stored on this device until
          saved, dismissed, or signed out. Your sign-in and app files are also
          kept here. Recovery copies are never applied to your account without
          your review.
        </p>
      </div>

      <div className="glass rounded-2xl p-4">
        <h2 className="mb-2 text-sm font-semibold text-ink-soft">About</h2>
        <p className="text-xs leading-relaxed text-muted">
          DailyMark v{APP_VERSION}
        </p>
        <p className="mt-2 text-xs text-muted">Account-synced desk</p>
        <p className="legal-links mt-3">
          <Link to="/privacy">Privacy Notice</Link>
          <span aria-hidden="true"> · </span>
          <Link to="/terms">Terms of Use</Link>
        </p>
      </div>
      </div>
    </div>
  );
}
