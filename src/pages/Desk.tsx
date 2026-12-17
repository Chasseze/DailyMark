import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import CaptureBar from "../components/CaptureBar";
import { useNotes } from "../context/notes-context";
import { useStreak } from "../hooks/useStreak";
import { loadPinnedThought, type PinnedThought } from "../lib/pinned-thought";
import {
  RETURN_MAX,
  ensureReturnQueue,
  loadReturnSessionSynced,
} from "../lib/return-queue";
import { dayKey } from "../lib/rhythm";
import { markdownExcerpt } from "../lib/markdown";

const RECENT_COUNT = 4;

function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

/**
 * The desk: where a session starts.
 *
 * Deliberately thin. Every card here except the capture bar is a doorway to a
 * page that owns the thing — Return and the quiz live on /daily, the streak's
 * history on /rhythm. The desk shows a count and gets out of the way, so there
 * is one place to change when any of them changes.
 */
export default function Desk() {
  const { notes, loading } = useNotes();
  const { streak } = useStreak();
  const today = useMemo(() => dayKey(new Date()), []);

  const [waiting, setWaiting] = useState<number | null>();
  const [thought, setThought] = useState<PinnedThought | null>(null);

  useEffect(() => {
    let active = true;
    void loadPinnedThought().then((row) => {
      if (active) setThought(row);
    });
    return () => {
      active = false;
    };
  }, []);

  // Same freeze the evening ritual uses, so the count and the page agree.
  useEffect(() => {
    if (loading) return;
    let active = true;
    void loadReturnSessionSynced(today).then((remote) => {
      // null means the read failed — leave the count blank rather than
      // showing a confident zero the account does not agree with.
      if (!active) return;
      if (!remote) {
        setWaiting(null);
        return;
      }
      const session = ensureReturnQueue(remote, notes);
      const left = session.queuedIds.filter((id) => !session.doneIds.includes(id)).length;
      setWaiting(Math.min(left, RETURN_MAX));
    });
    return () => {
      active = false;
    };
  }, [today, loading, notes]);

  const recent = useMemo(
    () =>
      [...notes]
        .filter((note) => !note.deleted_at)
        .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
        .slice(0, RECENT_COUNT),
    [notes]
  );

  const dateLine = new Date().toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  return (
    <div className="desk animate-in mx-auto max-w-3xl px-4 pt-6 sm:pt-9">
      <div className="relative mb-5">
        <Horizon />
        <div className="relative">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent-ink">{dateLine}</p>
          <h1 className="page-title mt-2 text-ink">{greeting()}</h1>
        </div>
      </div>

      <CaptureBar openAfterCreate={false} />

      <section className="mt-8" aria-labelledby="recent-heading">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 id="recent-heading" className="note-title text-xl text-ink">Recent notes</h2>
          <Link to="/notes" className="py-2 text-sm font-medium text-accent-ink hover:underline">
            All notes <span aria-hidden="true">→</span>
          </Link>
        </div>

        {loading ? (
          <div className="space-y-2">
            <div className="skeleton h-16" />
            <div className="skeleton h-16" />
          </div>
        ) : recent.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line-strong p-5 text-sm leading-relaxed text-muted">
            Jot a line above to save it here, or select <strong className="text-ink-soft">New note</strong> to start with a blank page.
          </div>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {recent.map((note) => {
              const title = note.title.trim() || "Untitled";
              const excerpt = markdownExcerpt(note.preview, 100);
              const updated = new Date(note.updated_at);
              return (
                <li key={note.id} className="flex items-center gap-2 transition-colors hover:bg-surface">
                  <Link to={"/notes/" + note.id} className="flex min-w-0 flex-1 items-center gap-3 py-3.5 pl-1">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-ink">{title}</p>
                      {excerpt && <p className="mt-1 truncate text-sm text-muted">{excerpt}</p>}
                    </div>
                    <time dateTime={note.updated_at} className="shrink-0 text-xs text-muted">
                      {dayKey(updated) === today
                        ? updated.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
                        : updated.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </time>
                  </Link>
                  <Link
                    to={"/notes/" + note.id + "/edit"}
                    aria-label={"Edit " + title}
                    title="Continue writing"
                    className="grid size-11 place-items-center rounded-xl text-muted transition-colors hover:bg-accent-soft hover:text-accent-ink"
                  >
                    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                      <path d="m4 20 1-5L17 3a2.83 2.83 0 0 1 4 4L9 19zM14 6l4 4" />
                    </svg>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="mt-8" aria-labelledby="today-heading">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="today-heading" className="note-title text-xl text-ink">Today</h2>
          <Link to="/rhythm" className="py-2 text-sm font-medium text-accent-ink hover:underline">
            {streak == null ? "View rhythm" : streak + "-day streak"} <span aria-hidden="true">→</span>
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Link to="/daily" className="desk-prompt">
            <CalendarIcon />
            <div>
              <p className="font-semibold text-ink">Daily quiz &amp; review</p>
              <p className="mt-1 text-sm text-muted">
                {waiting === undefined ? "Checking your queue…"
                  : waiting === null ? "Open your daily session"
                  : waiting === 0 ? "No notes waiting tonight"
                  : waiting + (waiting === 1 ? " note" : " notes") + " to revisit tonight"}
              </p>
            </div>
          </Link>
          <Link to={thought ? "/thoughts/" + thought.id : "/thoughts"} className="desk-prompt">
            <SparkIcon />
            <div className="min-w-0">
              <p className="font-semibold text-ink">{thought ? "Thought of the week" : "Thoughts"}</p>
              <p className="mt-1 line-clamp-2 text-sm text-muted">{thought?.title || "Explore the latest ideas"}</p>
            </div>
          </Link>
        </div>
      </section>
    </div>
  );
}

function Horizon() {
  return (
    <svg aria-hidden="true" className="absolute right-0 bottom-0 hidden w-2/5 text-accent-ink sm:block" viewBox="0 0 300 86" fill="none">
      <circle cx="195" cy="40" r="28" fill="currentColor" opacity=".18" />
      <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.4">
        <path opacity=".48" d="M36 70Q68 60 100 38T155 42Q179 53 212 57T286 72" />
        <path d="M8 76Q55 76 99 61T175 64Q223 78 292 78" />
        <path d="M163 60Q206 53 229 42T269 44L295 57M58 82H171M220 83H266" />
        <path d="M129 16q6 0 9 5 3-6 10-7M108 23q5 0 7 4 2-4 7-5" />
      </g>
    </svg>
  );
}

const lineIcon = "mt-0.5 size-5 shrink-0 text-accent-ink";

function CalendarIcon() {
  return (
    <svg viewBox="0 0 24 24" className={lineIcon} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.75" y="5.25" width="16.5" height="15" rx="2" />
      <path d="M3.75 9.75h16.5M8 3.5v3.5M16 3.5v3.5" />
    </svg>
  );
}

function SparkIcon() {
  return (
    <svg viewBox="0 0 24 24" className={lineIcon} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5a5.5 5.5 0 0 0-3 10.1V16h6v-2.4A5.5 5.5 0 0 0 12 3.5Z" />
      <path d="M10 18.5h4M10.5 21h3" />
    </svg>
  );
}
