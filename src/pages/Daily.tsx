import { weekOf } from "../lib/discovery";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useStreak } from "../hooks/useStreak";
import { useAuth } from "../context/auth-context";
import { useNotes } from "../context/notes-context";
import { useThoughts } from "../context/thoughts-context";
import ReadAloudButton from "../components/ReadAloudButton";
import { usePrefs } from "../context/prefs-context";
import { QuizMusic, isQuizMusicSupported } from "../lib/quiz-music";
import ReturnSection from "../components/ReturnSection";
import { errorMessage, requireSupabase } from "../lib/supabase";
import { buildWeeklyReviewMarkdown } from "../lib/weekly-review";
import { MOODS, isDailyMood, moodColor, moodInk, type DailyMood } from "../lib/mood-scale";
import {
  CATEGORY_META,
  QUESTIONS_PER_DAY,
  dateKey,
  daySeed,
  flushProgressOnUnload,
  readProgress,
  onProgressSaveState,
  pickQuestions,
  resolveQuestions,
  resultMessage,
  resultTier,
  saveProgress,
  type ProgressSaveState,
  type QuizPhase,
  type QuizProgress,
  type QuizQuestion,
} from "../lib/quiz";
import {
  MIN_NOTE_QUIZ_POOL,
  buildNoteQuestions,
  collectCloze,
  loadNoteQuizPool,
  type NoteQuizSource,
} from "../lib/note-quiz";

interface Quote {
  text: string;
  source: string;
}

const QUOTES: Quote[] = [
  { text: "The only way to do great work is to love what you do.", source: "Steve Jobs" },
  { text: "Simplicity is the ultimate sophistication.", source: "Leonardo da Vinci" },
  { text: "Stay hungry, stay foolish.", source: "Steve Jobs" },
  { text: "The journey of a thousand miles begins with a single step.", source: "Lao Tzu" },
  { text: "What we know is a drop, what we don't know is an ocean.", source: "Isaac Newton" },
  { text: "In the middle of difficulty lies opportunity.", source: "Albert Einstein" },
  { text: "Done is better than perfect.", source: "Sheryl Sandberg" },
];

function pickQuote(seed: number) {
  return QUOTES[seed % QUOTES.length];
}

function freshProgress(key: string, attempt: number, questions: QuizQuestion[]): QuizProgress {
  return {
    dateKey: key,
    attempt,
    questionIds: questions.map((q) => q.id),
    index: 0,
    score: 0,
    selected: null,
    phase: "ready",
  };
}

/** Where a round's questions came from. */
type QuizSource = "general" | "notes";

/** Note questions carry their origin in the id, so a saved round knows itself. */
function sourceOf(questionIds: readonly string[]): QuizSource {
  return questionIds.some((id) => id.startsWith("note:")) ? "notes" : "general";
}

/** Today's fresh set, shown while the account's saved progress loads. */
function bootstrapProgress(key: string): { progress: QuizProgress; questions: QuizQuestion[] } {
  const questions = pickQuestions(key, 0);
  return { progress: freshProgress(key, 0, questions), questions };
}

const TIER_FLOURISH: Record<ReturnType<typeof resultTier>, { label: string }> = {
  perfect: { label: "Perfect score" },
  strong: { label: "Excellent" },
  ok: { label: "Nice work" },
  try: { label: "Keep going" },
};

export default function Daily() {
  const { streak } = useStreak();
  const { user } = useAuth();
  const { addNote, notes, inboxId } = useNotes();
  const { pinned: personalPin, catalog } = useThoughts();
  const week = weekOf(new Date());
  const pinned = personalPin ?? catalog.find((item) => item.featured_week === week);
  const navigate = useNavigate();
  const key = useMemo(() => dateKey(), []);
  const seed = useMemo(() => daySeed(key), [key]);
  const quote = useMemo(() => pickQuote(seed), [seed]);
  const [jotBusy, setJotBusy] = useState(false);
  const [jotError, setJotError] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [selectedMood, setSelectedMood] = useState<DailyMood | null>(null);
  const [moodBusy, setMoodBusy] = useState(false);

  const [{ progress, questions }, setState] = useState(() => bootstrapProgress(key));

  // Soft piano while a round is in play. It starts from a tap (browsers block
  // sound until then), stops when the round ends or the page is left, and the
  // mute choice is kept on the account.
  const { prefs, patchPrefs } = usePrefs();
  const musicOn = prefs.quizMusic !== false;
  const musicSupported = useMemo(() => isQuizMusicSupported(), []);
  const musicRef = useRef<QuizMusic | null>(null);
  const inRound = progress.phase === "question" || progress.phase === "feedback";
  const playMusic = useCallback(() => {
    if (!musicSupported) return;
    if (!musicRef.current) musicRef.current = new QuizMusic();
    musicRef.current.start();
  }, [musicSupported]);
  useEffect(() => {
    if (!inRound || !musicOn) musicRef.current?.stop();
  }, [inRound, musicOn]);
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") musicRef.current?.stop();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      musicRef.current?.dispose();
      musicRef.current = null;
    };
  }, []);
  const toggleMusic = () => {
    const next = !musicOn;
    void patchPrefs({ quizMusic: next });
    if (next && inRound) playMusic();
    else musicRef.current?.stop();
  };

  // The cloze pool needs whole note bodies, which the notes list does not carry,
  // so it is fetched once and reused for every round and replay.
  const [pool, setPool] = useState<NoteQuizSource[] | null>(null);
  const [poolError, setPoolError] = useState<string | null>(null);

  const source = sourceOf(progress.questionIds);
  const cloze = useMemo(() => (pool ? collectCloze(pool) : []), [pool]);
  const notesReady = cloze.length >= MIN_NOTE_QUIZ_POOL;

  useEffect(() => {
    if (!user) return;
    let active = true;
    void loadNoteQuizPool().then((rows) => {
      if (active) setPool(rows);
    });
    return () => {
      active = false;
    };
  }, [user]);

  // Until the account's round has actually been read, writing is forbidden. A
  // second device used to render a fresh round while the read was still in
  // flight (or had failed), and the first click wrote that blank over the real
  // row — the "desktop replaced my synced data" case.
  const [readState, setReadState] = useState<"reading" | "ready" | "failed">("reading");

  // Swap in the account's saved progress for today once it arrives. A saved
  // round drawn from notes has to be rebuilt from the pool before its ids mean
  // anything, so it waits for the pool rather than silently reverting to the
  // bank. The effect re-runs when the pool lands, so this latch keeps it to a
  // single restore: a second one would overwrite answers given in the meantime
  // with the round as it stood when the page opened.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    let active = true;
    void readProgress(key).then((result) => {
      if (!active || restoredRef.current) return;

      if (result.status === "failed") {
        // Leave restoredRef alone so a later pool change retries the read.
        setReadState("failed");
        return;
      }
      if (result.status === "empty") {
        restoredRef.current = true;
        setReadState("ready");
        return;
      }

      const remote = result.progress;
      let resolved: QuizQuestion[] | null;
      if (sourceOf(remote.questionIds) === "notes") {
        // Nothing to rebuild against yet — leave it for the pool's re-run.
        if (!pool) return;
        resolved = resolveQuestions(
          remote.questionIds,
          buildNoteQuestions(collectCloze(pool), key, remote.attempt)
        );
      } else {
        resolved = resolveQuestions(remote.questionIds);
      }
      restoredRef.current = true;
      setReadState("ready");
      if (resolved) setState({ progress: remote, questions: resolved });
    });
    return () => {
      active = false;
    };
  }, [key, pool]);

  // The round lives only in the account, so a failed write has to be visible
  // rather than swallowed.
  const [saveState, setSaveState] = useState<ProgressSaveState>("idle");
  useEffect(() => onProgressSaveState(setSaveState), []);

  // A normal request dies with the tab, which is how a last answer goes
  // missing. This one is sent with keepalive on the way out.
  useEffect(() => {
    const flush = () => void flushProgressOnUnload();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  // Load today's mood check-in from Supabase.
  useEffect(() => {
    if (!user) return;
    let active = true;
    void (async () => {
      try {
        const db = requireSupabase();
        const { data, error } = await db
          .from("daily_moods")
          .select("mood")
          .eq("user_id", user.id)
          .eq("date_key", key)
          .maybeSingle();
        if (!active || error || !data?.mood) return;
        if (isDailyMood(data.mood)) setSelectedMood(data.mood);
      } catch {
        // offline / missing table — mood UI still works locally
      }
    })();
    return () => {
      active = false;
    };
  }, [user, key]);

  const update = useCallback(
    (next: QuizProgress, nextQuestions?: QuizQuestion[]) => {
      setState((prev) => ({
        progress: next,
        questions: nextQuestions ?? prev.questions,
      }));
      // Only once the account's round is known. Otherwise a local round could
      // overwrite one this device has not seen yet.
      if (readState === "ready") saveProgress(next);
    },
    [readState]
  );

  const selectMood = async (mood: DailyMood) => {
    if (!user || moodBusy) return;
    setSelectedMood(mood);
    setMoodBusy(true);
    try {
      const db = requireSupabase();
      const { error } = await db.from("daily_moods").upsert({
        user_id: user.id,
        date_key: key,
        mood,
      });
      if (error) throw error;
    } catch {
      // Keep the optimistic selection; retry on next tap.
    } finally {
      setMoodBusy(false);
    }
  };

  const jotReflection = async () => {
    if (jotBusy) return;
    setJotBusy(true);
    setJotError(null);
    try {
      const note = await addNote({
        title: `Reflection · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
        content: `> ${quote.text}\n>\n> — ${quote.source}\n\n`,
        notebook_id: null,
        is_pinned: false,
        tags: ["daily"],
      });
      navigate("/notes/" + note.id + "/edit");
    } catch (err) {
      setJotError(errorMessage(err));
    } finally {
      setJotBusy(false);
    }
  };

  const startWeeklyReview = async () => {
    if (reviewBusy) return;
    setReviewBusy(true);
    setReviewError(null);
    try {
      const { title, content } = buildWeeklyReviewMarkdown({ notes, streak });
      const note = await addNote({
        title,
        content,
        notebook_id: inboxId,
        is_pinned: false,
        tags: ["weekly-review"],
      });
      navigate("/notes/" + note.id + "/edit");
    } catch (err) {
      setReviewError(errorMessage(err));
    } finally {
      setReviewBusy(false);
    }
  };

  const current = questions[Math.min(progress.index, Math.max(questions.length - 1, 0))];
  const isCorrect = progress.selected === current?.answer;
  const total = questions.length || QUESTIONS_PER_DAY;
  const meta = current ? CATEGORY_META[current.category] : null;
  const tier = resultTier(progress.score, total);
  const flourish = TIER_FLOURISH[tier];
  // Remount the question card when the prompt changes so the enter animation
  // plays — leave the phase out of the key so feedback does not re-animate options.
  const questionKey = `${progress.attempt}-${progress.index}`;

  const startQuiz = () => {
    if (musicOn) playMusic();
    update({
      ...progress,
      index: 0,
      score: 0,
      selected: null,
      phase: "question",
    });
  };

  const choose = (opt: string) => {
    if (progress.phase !== "question" || progress.selected || !current) return;
    // A round restored after a reload has had no tap yet, so start here.
    if (musicOn) playMusic();
    const correct = opt === current.answer;
    update({
      ...progress,
      selected: opt,
      score: progress.score + (correct ? 1 : 0),
      phase: "feedback",
    });
  };

  const goNext = () => {
    const nextIndex = progress.index + 1;
    if (nextIndex >= total) {
      update({ ...progress, phase: "results", selected: null });
      return;
    }
    update({
      ...progress,
      index: nextIndex,
      selected: null,
      phase: "question",
    });
  };

  /** Draws a round from one source and starts it. */
  const startRound = (nextSource: QuizSource, attempt: number, phase: QuizPhase) => {
    const nextQuestions =
      nextSource === "notes" ? buildNoteQuestions(cloze, key, attempt) : pickQuestions(key, attempt);
    if (!nextQuestions.length) {
      setPoolError("Not enough marked-up notes yet to build a round.");
      return;
    }
    setPoolError(null);
    update(
      {
        dateKey: key,
        attempt,
        questionIds: nextQuestions.map((q) => q.id),
        index: 0,
        score: 0,
        selected: null,
        phase,
      },
      nextQuestions
    );
  };

  /** A new attempt draws a different mix from the same source for the same day. */
  const playAgain = () => {
    if (musicOn) playMusic();
    startRound(source, progress.attempt + 1, "question");
  };

  /** Switching source resets to a fresh unplayed round rather than mid-round. */
  const selectSource = (next: QuizSource) => {
    if (next === source) return;
    startRound(next, 0, "ready");
  };

  const categoriesInRound = useMemo(() => {
    const seen = new Set<string>();
    const list: QuizQuestion["category"][] = [];
    for (const question of questions) {
      if (!seen.has(question.category)) {
        seen.add(question.category);
        list.push(question.category);
      }
    }
    return list;
  }, [questions]);

  // Two sources, one round: the bundled bank, or blanks cut out of your own
  // notes. Rendered in both the ready panel and the results panel — "Play
  // again" jumps straight back to a question, so a round that is already under
  // way has no other route back to this choice until the next day.
  const sourceToggle = (
    <div
      role="group"
      aria-label="Question source"
      className="mb-4 flex gap-1 rounded-xl bg-surface-2 p-1"
    >
      {([
        { id: "general" as const, label: "General" },
        { id: "notes" as const, label: "From your notes" },
      ]).map((tab) => {
        const active = source === tab.id;
        const disabled = tab.id === "notes" && !notesReady;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => selectSource(tab.id)}
            disabled={disabled}
            aria-pressed={active}
            title={
              disabled
                ? "Bold or ==highlight== key terms in your notes to unlock this"
                : undefined
            }
            className={
              "flex-1 rounded-lg px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 " +
              (active ? "bg-accent-soft text-accent-ink" : "text-muted hover:text-ink-soft")
            }
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="animate-in mx-auto max-w-4xl px-4 pt-6">
      <div className="mb-6 flex items-center justify-between gap-3">
        <div>
          <h1 className="page-title text-ink">Daily spark</h1>
          <p className="mt-2 text-sm text-muted">
            {new Date().toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
          </p>
        </div>
        <div className="flex items-center gap-1.5 rounded-lg bg-accent-soft px-3 py-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-accent-ink">
            Streak
          </span>
          <span className="text-sm font-semibold text-accent-ink">{streak ?? "–"}</span>
        </div>
      </div>

      <section className="mb-4">
        <p className="text-xs font-medium uppercase tracking-wider text-muted">
          How are you feeling?
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {MOODS.map((mood) => {
            const active = selectedMood === mood;
            return (
              <button
                key={mood}
                type="button"
                onClick={() => void selectMood(mood)}
                disabled={moodBusy}
                style={
                  active
                    ? { backgroundColor: moodColor(mood), color: moodInk(mood) }
                    : undefined
                }
                className={
                  "rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50 " +
                  (active
                    ? "font-medium"
                    : "bg-surface text-muted hover:bg-surface-2 hover:text-ink-soft")
                }
              >
                {mood}
              </button>
            );
          })}
        </div>
      </section>

      {pinned && (
        <Link
          to={"/thoughts/" + pinned.id}
          className="feature-card mb-4"
        >
          <span className="text-xs font-medium uppercase tracking-wider text-accent-ink">
            Thought of the week
          </span>
          <p className="note-title mt-2 text-base leading-snug text-ink">
            {pinned.title}
          </p>
          <span className="mt-2 inline-block text-sm font-medium text-accent-ink">Open →</span>
        </Link>
      )}

      <section className="glass mb-4 rounded-3xl p-6">
        <div className="flex items-start justify-between gap-2">
          <span className="inline-block rounded-lg bg-accent-soft px-3 py-1 text-xs font-medium uppercase tracking-wider text-accent-ink">
            Quote of the day
          </span>
          <ReadAloudButton
            compact
            request={{
              id: "daily-quote",
              label: "Quote of the day",
              text: `${quote.text} — ${quote.source}`,
              markdown: false,
            }}
          />
        </div>
        <p className="note-title mt-4 text-xl leading-snug text-ink">
          {quote.text}
        </p>
        <p className="mt-3 text-sm text-muted">— {quote.source}</p>
        <button
          type="button"
          onClick={() => void jotReflection()}
          disabled={jotBusy}
          className="mt-4 inline-block text-sm font-medium text-accent-ink hover:text-accent disabled:opacity-50"
        >
          {jotBusy ? "Opening note…" : "Jot a reflection →"}
        </button>
        {jotError && <p className="mt-2 text-xs text-danger">{jotError}</p>}
        <div className="mt-4 border-t border-line pt-4">
          <button
            type="button"
            onClick={() => void startWeeklyReview()}
            disabled={reviewBusy}
            className="text-sm font-medium text-ink-soft transition-colors hover:text-accent disabled:opacity-50"
          >
            {reviewBusy ? "Opening weekly review…" : "Start weekly review →"}
          </button>
          {reviewError && <p className="mt-2 text-xs text-danger">{reviewError}</p>}
        </div>
      </section>

      <section className="glass mb-4 rounded-3xl p-6">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-block rounded-lg bg-accent-soft px-3 py-1 text-xs font-medium uppercase tracking-wider text-accent-ink">
            Daily quiz
          </span>
          {progress.phase !== "ready" && progress.phase !== "results" && (
            <span className="text-xs text-muted">
              {progress.index + 1} / {total}
            </span>
          )}
          {musicSupported && progress.phase !== "results" && (
            <button
              type="button"
              onClick={toggleMusic}
              aria-pressed={musicOn}
              aria-label={musicOn ? "Turn quiz music off" : "Turn quiz music on"}
              title={musicOn ? "Music on" : "Music off"}
              className={
                "ml-auto rounded-lg px-2 py-1 text-xs font-medium transition-colors hover:bg-surface-2 " +
                (musicOn ? "text-accent-ink" : "text-muted")
              }
            >
              {musicOn ? "♪ Music on" : "♪ Music off"}
            </button>
          )}
          {progress.attempt > 0 && progress.phase === "ready" && (
            <span className="text-xs text-muted">Round {progress.attempt + 1}</span>
          )}
          {saveState !== "idle" && (
            <span
              className={
                "text-xs " + (saveState === "error" ? "text-danger" : "text-muted")
              }
              role={saveState === "error" ? "status" : undefined}
            >
              {saveState === "error" ? "Not saved — will retry" : "Saving…"}
            </span>
          )}
        </div>

        {progress.phase !== "ready" && progress.phase !== "results" && (
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div
              className="quiz-progress-fill h-full rounded-full bg-accent"
              style={{
                width: `${((progress.index + (progress.phase === "feedback" ? 1 : 0)) / total) * 100}%`,
              }}
            />
          </div>
        )}

        {progress.phase === "ready" && (
          <div className="quiz-panel mt-4">
            {sourceToggle}

            <p className="note-title text-xl text-ink">
              {source === "notes"
                ? `${total} questions · from your notes`
                : `${total} questions · mixed categories`}
            </p>
            <p className="mt-2 text-sm text-muted">
              {source === "notes"
                ? "Terms you bolded or highlighted, blanked out of the sentence you wrote them in. The wrong answers are your own words too."
                : "Medicine, science, current affairs, general knowledge and more. Finish for a score — play again and the set rotates."}
            </p>
            {!notesReady && pool !== null && (
              <p className="mt-2 text-xs text-faint">
                Bold or ==highlight== key terms as you write and they become questions here.
              </p>
            )}
            {poolError && <p className="mt-2 text-xs text-danger">{poolError}</p>}
            <div className="mt-4 flex flex-wrap gap-1.5">
              {categoriesInRound.map((category) => {
                const chip = CATEGORY_META[category];
                return (
                  <span
                    key={category}
                    className={`inline-flex items-center rounded-lg px-2.5 py-1 text-xs font-medium ${chip.tone}`}
                  >
                    {chip.label}
                  </span>
                );
              })}
            </div>
            <button
              type="button"
              onClick={startQuiz}
              className="btn-primary mt-5 w-full rounded-xl px-4 py-3 text-sm"
            >
              Start today's quiz
            </button>
          </div>
        )}

        {(progress.phase === "question" || progress.phase === "feedback") && current && meta && (
          <div key={questionKey} className="quiz-panel mt-4">
            <div
              className={`inline-flex items-center rounded-lg px-2.5 py-1 text-xs font-medium ${meta.tone}`}
            >
              {meta.label}
            </div>
            <p className="note-title mt-3 text-lg leading-snug text-ink">
              {current.text}
            </p>

            <div className="mt-5 space-y-2">
              {current.options.map((opt, optionIndex) => {
                let cls =
                  "quiz-option w-full rounded-xl border px-4 py-3 text-left text-sm transition-all ";
                if (progress.phase === "question") {
                  cls +=
                    "border-line bg-surface text-ink-soft hover:border-accent/50 hover:bg-surface-2";
                } else if (opt === current.answer) {
                  cls += "quiz-option-correct";
                } else if (opt === progress.selected) {
                  cls += "quiz-option-wrong border-danger/40 bg-danger-soft text-danger";
                } else {
                  cls +=
                    "border-line bg-surface text-muted";
                }
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => choose(opt)}
                    disabled={progress.phase !== "question"}
                    style={{ animationDelay: `${optionIndex * 40}ms` }}
                    className={cls}
                  >
                    <span className="mr-2 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-surface text-xs font-semibold text-muted/80">
                      {String.fromCharCode(65 + optionIndex)}
                    </span>
                    {opt}
                  </button>
                );
              })}
            </div>

            {progress.phase === "feedback" && (
              <div className="quiz-feedback mt-4 space-y-3">
                <div
                  className={
                    "rounded-xl p-3 text-sm " +
                    (isCorrect
                      ? "quiz-feedback--ok"
                      : "bg-danger-soft text-danger")
                  }
                >
                  <p className="font-medium">
                    {isCorrect ? (
                      <>
                        <span aria-hidden="true">✓ </span>Correct.
                      </>
                    ) : (
                      <>
                        <span aria-hidden="true">✗ </span>Not quite — answer: {current.answer}
                      </>
                    )}
                  </p>
                  <p className="mt-1 text-xs opacity-90">{current.explain}</p>
                </div>
                <button
                  type="button"
                  onClick={goNext}
                  className="btn-primary w-full rounded-xl px-4 py-3 text-sm"
                >
                  {progress.index + 1 >= total ? "See results" : "Next question"}
                </button>
              </div>
            )}
          </div>
        )}

        {progress.phase === "results" && (
          <div className="quiz-results mt-4 text-center">
            <p className="text-xs font-medium uppercase tracking-wider text-muted">
              {flourish.label}
              {progress.attempt > 0 ? ` · round ${progress.attempt + 1}` : ""}
            </p>
            <p className="note-title mt-2 text-3xl text-ink">
              <span className="quiz-score-pop">{progress.score}</span>
              <span className="text-muted"> / {total}</span>
            </p>
            <p className="mt-2 text-sm text-muted">
              {resultMessage(progress.score, total)}
            </p>
            <div className="mt-5 text-left">{sourceToggle}</div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={playAgain}
                className="flex-1 rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium text-ink-soft transition-colors hover:bg-surface-2"
              >
                Play again · new questions
              </button>
              <Link
                to="/notes"
                className="flex flex-1 items-center justify-center rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-on-accent"
              >
                Back to notes
              </Link>
            </div>
          </div>
        )}
      </section>

      <ReturnSection />
    </div>
  );
}
