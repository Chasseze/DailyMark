import { usePrefs } from "../context/prefs-context";
import { sourceWebUrl } from "../lib/thought-source";
import { weekOf } from "../lib/discovery";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import Markdown from "../components/Markdown";
import ReadAloudButton from "../components/ReadAloudButton";
import LibraryCollectionBar from "../components/LibraryCollectionBar";
import ThoughtSourcePanel from "../components/ThoughtSourcePanel";
import ThoughtsLoadError from "../components/ThoughtsLoadError";
import type { Note } from "../lib/types";
import { shareUrl } from "../lib/share";
import { useNotes } from "../context/notes-context";
import { useThoughts } from "../context/thoughts-context";
import { errorMessage } from "../lib/supabase";
import { liveExpiresAt } from "../lib/thoughts-rotation";
import type { Thought } from "../lib/types";

export default function ThoughtView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { getThought, loading, error } = useThoughts();
  const thought = id ? getThought(id) : undefined;

  if (loading) {
    return (
      <div className="flex h-full min-h-[16rem] items-center justify-center">
        <p className="text-sm text-muted">Loading…</p>
      </div>
    );
  }

  if (!thought) {
    return (
      <div className="flex h-full min-h-[16rem] flex-col items-center justify-center px-4">
        <div className="lg:hidden"><ThoughtsLoadError /></div>
        <p className="text-muted">{error ? "This thought could not be loaded." : "Thought not found"}</p>
        <button
          type="button"
          onClick={() => navigate("/thoughts")}
          className="mt-4 text-sm text-accent-ink"
        >
          ← Back to thoughts
        </button>
      </div>
    );
  }

  return <ThoughtArticle key={thought.id} thought={thought} />;
}

function ThoughtArticle({ thought }: { thought: Thought }) {
  const navigate = useNavigate();
  const {
    isBookmarked,
    toggleBookmark,
    pinThought,
    pinned,
    featured,
    saved: savedList,
    catalog,
    rotationHint,
    sources,
    createPersonalVersion,
    personalReady,
  } = useThoughts();
  const { ensureNote, createNoteShare, notes, trash } = useNotes();
  const source = sources.get(thought.id);
  const [version, setVersion] = useState<"source" | "mine">("source");
  // The note behind "My version", once PersonalThoughtVersion has loaded it.
  const myNoteId = source?.note_id ?? null;
  const myNote = myNoteId
    ? (notes.find((n) => n.id === myNoteId) ?? trash.find((n) => n.id === myNoteId))
    : undefined;
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [shareState, setShareState] = useState<"idle" | "copied">("idle");
  const saved = isBookmarked(thought.id);
  const isPinned = pinned?.id === thought.id;
  const onLiveShelf = !saved && featured.some((t) => t.id === thought.id);

  // Flip through whichever shelf this piece belongs to — the live feed if it's
  // a fresh drop, the Saved shelf if it's bookmarked, else the full catalog —
  // so ← / → moves through the list the same way tapping would. Deliberately
  // not extended to Notes.
  const browseList = useMemo(() => {
    if (featured.some((t) => t.id === thought.id)) return featured;
    if (savedList.some((t) => t.id === thought.id)) return savedList;
    return catalog;
  }, [featured, savedList, catalog, thought.id]);
  const browseIndex = browseList.findIndex((t) => t.id === thought.id);
  const prevThought = browseIndex > 0 ? browseList[browseIndex - 1] : undefined;
  const nextThought =
    browseIndex >= 0 && browseIndex < browseList.length - 1
      ? browseList[browseIndex + 1]
      : undefined;

  const goTo = useCallback(
    (target?: Thought) => {
      if (target) navigate("/thoughts/" + target.id);
    },
    [navigate],
  );

  // Arrow-key browsing. Ignore it while typing (the desktop list pane keeps a
  // search box mounted alongside this view) or when a modifier is held.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
        return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowLeft" && prevThought) {
        event.preventDefault();
        goTo(prevThought);
      } else if (event.key === "ArrowRight" && nextThought) {
        event.preventDefault();
        goTo(nextThought);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prevThought, nextThought, goTo]);

  const date = new Date(thought.published_at).toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const spoken = [thought.title, thought.content]
    .filter((part) => part.trim())
    .join("\n\n");

  const iconBtn =
    "rounded-xl p-2 text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted";

  const handleShare = async () => {
    const credit = [thought.author, thought.source_name]
      .filter(Boolean)
      .join(" · ");
    try {
      const personal = version === "mine" && source?.note_id;
      const url = personal
        ? shareUrl(await createNoteShare(personal))
        : sourceWebUrl(thought.source_url) || window.location.href;
      const text = personal
        ? `Personal version of ${thought.title} — based on ${credit || "a DailyMark curated reflection"}`
        : credit
          ? thought.source_title ? `${thought.title} · DailyMark reflection inspired by ${thought.source_title} — ${credit}` : `${thought.title} — ${credit}`
          : thought.title;
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ title: thought.title, text, url });
      } else if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(`${text}\n${url}`);
        setShareState("copied");
        window.setTimeout(() => setShareState("idle"), 1800);
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError")
        setActionError(errorMessage(err));
    }
  };

  const handleBookmark = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await toggleBookmark(thought.id);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePin = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await pinThought(isPinned ? null : thought.id);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleWriteNote = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const noteId =
        source?.note_id ?? (await createPersonalVersion(thought.id));
      await ensureNote(noteId);
      navigate("/notes/" + noteId + "/edit");
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="note-view animate-in px-4 pt-6">
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => navigate("/thoughts")}
          // The list is already beside this pane from lg up.
          className={iconBtn + " lg:hidden"}
          aria-label="Back to thoughts list"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15.5 5.5 9 12l6.5 6.5"
            />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => goTo(prevThought)}
          disabled={!prevThought}
          className={iconBtn}
          aria-label="Previous thought"
          title={
            prevThought
              ? `Previous · ${prevThought.title}`
              : "No previous thought"
          }
        >
          <ChevronIcon direction="left" />
        </button>
        <button
          type="button"
          onClick={() => goTo(nextThought)}
          disabled={!nextThought}
          className={iconBtn}
          aria-label="Next thought"
          title={
            nextThought ? `Next · ${nextThought.title}` : "No next thought"
          }
        >
          <ChevronIcon direction="right" />
        </button>
        <div className="min-w-0 flex-1" />
        {/* One Listen button in the toolbar for both versions: it reads
            whichever one is on screen. */}
        <ReadAloudButton
          request={
            version === "mine" && myNoteId
              ? {
                  id: "note:" + myNoteId,
                  label: myNote?.title || thought.title,
                  text: myNote?.bodyLoaded
                    ? [myNote.title, myNote.content].join("\n\n")
                    : "",
                }
              : {
                  id: "thought:" + thought.id,
                  label: thought.title,
                  text: spoken,
                }
          }
        />
        <button
          type="button"
          onClick={() => void handleShare()}
          className={iconBtn}
          aria-label="Share thought"
          title={shareState === "copied" ? "Link copied" : "Share"}
        >
          {shareState === "copied" ? (
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="m5 13 4 4L19 7"
              />
            </svg>
          ) : (
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="m16 6-4-4-4 4M12 2v14"
              />
            </svg>
          )}
        </button>
        <button
          type="button"
          onClick={() => void handleBookmark()}
          disabled={busy || !personalReady}
          className={
            iconBtn +
            " " +
            (saved ? "text-accent-ink hover:text-accent" : "") +
            " disabled:opacity-50"
          }
          aria-label={saved ? "Remove from saved" : "Save thought"}
          title={saved ? "Saved" : "Save"}
        >
          <BookmarkIcon filled={saved} />
        </button>
        <button
          type="button"
          onClick={() => void handlePin()}
          disabled={busy || !personalReady || !catalog.some((t) => t.id === thought.id)}
          className={
            iconBtn +
            " " +
            (isPinned ? "text-accent-ink hover:text-accent" : "") +
            " disabled:opacity-50"
          }
          aria-label={
            isPinned
              ? "Unpin Thought of the week"
              : "Pin as Thought of the week"
          }
          title={isPinned ? "Unpin Thought of the week" : "Thought of the week"}
        >
          <PinIcon filled={isPinned} />
        </button>
        {version === "source" && (
          <button
            type="button"
            onClick={() => void handleWriteNote()}
            disabled={busy || !personalReady}
            className="rounded-xl px-3 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-soft hover:text-accent disabled:opacity-50"
          >
            {source?.note_id ? "Edit my version" : "Create my version"}
          </button>
        )}
      </div>

      {actionError && (
        <div className="mb-3 rounded-xl bg-danger-soft p-3 text-xs text-danger">
          {actionError}
        </div>
      )}
      <div className="lg:hidden"><ThoughtsLoadError /></div>

      <div className="mb-4 flex flex-wrap gap-2" aria-label="Thought versions">
        <button
          type="button"
          onClick={() => setVersion("source")}
          aria-pressed={version === "source"}
          className={`min-h-11 rounded-xl px-4 text-sm font-medium ${version === "source" ? "bg-accent-soft text-accent-ink" : "bg-surface-2 text-muted"}`}
        >
          {source ? "Saved source" : "Curated thought"}
        </button>
        {source?.note_id && (
          <button
            type="button"
            onClick={() => setVersion("mine")}
            aria-pressed={version === "mine"}
            className={`min-h-11 rounded-xl px-4 text-sm font-medium ${version === "mine" ? "bg-accent-soft text-accent-ink" : "bg-surface-2 text-muted"}`}
          >
            My version
          </button>
        )}
      </div>

      {version === "mine" && source?.note_id ? (
        <PersonalThoughtVersion key={source.note_id} noteId={source.note_id} />
      ) : (
        <article className="note-view__article glass rounded-2xl p-5">
          {source && (
            <p className="mb-3 text-xs text-muted">
              Source copy captured{" "}
              {new Date(source.captured_at).toLocaleDateString()}
              {source.origin === "backup" ? " · Restored from backup" : ""}.
              Preserved separately from your writing.
            </p>
          )}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {saved ? (
              <span className="rounded-md bg-surface-2 px-2 py-0.5 text-xs font-semibold uppercase tracking-wider text-ink-soft">
                Saved
              </span>
            ) : onLiveShelf ? (
              <span className="rounded-md bg-accent-soft px-2 py-0.5 text-xs font-semibold uppercase tracking-wider text-accent-ink">
                Live · {rotationHint}
              </span>
            ) : (
              <span className="rounded-md bg-surface-2 px-2 py-0.5 text-xs font-semibold uppercase tracking-wider text-muted">
                Off the live feed
              </span>
            )}
            {(isPinned || (!pinned && thought.featured_week === weekOf(new Date()))) && (
              <span className="rounded-md bg-accent-soft px-2 py-0.5 text-xs font-semibold uppercase tracking-wider text-accent-ink">
                Thought of the week
              </span>
            )}
            {thought.collection ? (
              <span className="rounded-md bg-surface-2 px-2 py-0.5 text-xs font-semibold uppercase tracking-wider text-ink-soft">
                {thought.collection}
              </span>
            ) : null}
          </div>
          {onLiveShelf && (
            <p className="mb-3 text-xs text-muted">
              In Live until{" "}
              {liveExpiresAt(thought).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
            </p>
          )}

          <h1 className="note-title mb-1 break-words text-2xl text-ink">
            {thought.title}
          </h1>
          <p className="mb-4 text-xs text-muted">
            {date}
            {thought.source_title
              ? ` · ${Math.max(1, Math.ceil(thought.content.split(/\s+/).length / 200))} min read · AI-assisted reflection`
              : thought.author ? ` · ${thought.author}` : ""}
          </p>

          {thought.tags.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-1.5">
              {thought.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md bg-accent-soft px-2.5 py-0.5 text-xs text-accent-ink"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}

          <div className="mt-2 min-w-0 text-sm leading-relaxed text-ink-soft">
            {thought.content.trim() ? (
              <Markdown notes={[]}>{thought.content}</Markdown>
            ) : (
              <p className="italic text-muted">This thought is empty.</p>
            )}
          </div>

          <ThoughtAttribution thought={thought} />
          {thought.collection && <TopicFeedback topic={thought.collection} />}
          <LibraryCollectionBar kind="thought" itemId={thought.id} />
        </article>
      )}
    </div>
  );
}

function PersonalThoughtVersion({ noteId }: { noteId: string }) {
  const { ensureNote, notes, trash } = useNotes();
  const [result, setResult] = useState<Note | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current =
    notes.find((n) => n.id === noteId) ?? trash.find((n) => n.id === noteId);
  const note = current?.bodyLoaded ? current : result;
  useEffect(() => {
    let active = true;
    void ensureNote(noteId)
      .then((row) => {
        if (!active) return;
        if (!row) setError("Personal version not found.");
        else setResult(row);
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [ensureNote, noteId]);
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {error}
      </p>
    );
  if (!note)
    return (
      <p role="status" className="text-sm text-muted">
        Loading your version…
      </p>
    );
  return (
    <article className="note-view__article glass rounded-2xl p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="note-title text-2xl text-ink">
          {note.title || "Untitled"}
        </h1>
        <Link
          to={`/notes/${noteId}${note.deleted_at ? "" : "/edit"}`}
          className="min-h-11 rounded-xl bg-accent-soft px-4 py-3 text-sm font-medium text-accent-ink"
        >
          {note.deleted_at ? "Restore from Trash" : "Edit my version"}
        </Link>
      </div>
      {note.deleted_at && (
        <p className="text-sm text-muted">
          Your version is in Trash. Restore it to continue editing.
        </p>
      )}
      {note.thoughtSource && (
        <ThoughtSourcePanel
          showThoughtLink={false}
          source={note.thoughtSource}
          title={note.title}
          content={note.content}
        />
      )}
      <div className="text-sm leading-relaxed text-ink-soft">
        <Markdown>{note.content}</Markdown>
      </div>
    </article>
  );
}

function ChevronIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d={
          direction === "left"
            ? "M15 5.5 8.5 12l6.5 6.5"
            : "M9 5.5 15.5 12 9 18.5"
        }
      />
    </svg>
  );
}

function BookmarkIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M7 4.75h10A1.25 1.25 0 0 1 18.25 6v14L12 16.25 5.75 20V6A1.25 1.25 0 0 1 7 4.75Z"
      />
    </svg>
  );
}

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M15 4.5 9.5 10l-2 5.5L13 13.5 18.5 8M9.5 10 5 14.5"
      />
    </svg>
  );
}

function TopicFeedback({ topic }: { topic: string }) {
  const { prefs, patchPrefs, loading } = usePrefs();
  const current = prefs.thoughtTopics?.[topic];
  function choose(value: number) {
    const next = { ...prefs.thoughtTopics };
    if (current === value) delete next[topic];
    else next[topic] = value;
    void patchPrefs({ thoughtTopics: next });
  }
  return (
    <div className="my-5 text-sm text-muted">
      <p>How often should {topic} appear near the top of Live?</p>
      <div className="mt-2 flex gap-2">
        {[1, -1].map((value) => (
          <button key={value} type="button" disabled={loading} aria-pressed={current === value}
            className="rounded-xl bg-surface-2 px-4 py-2 text-ink-soft aria-pressed:bg-accent-soft aria-pressed:text-accent-ink"
            onClick={() => choose(value)}>
            {value === 1 ? "More often" : "Less often"}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Always shown — points readers back to the original owner / source. */
function ThoughtAttribution({ thought }: { thought: Thought }) {
  const url = sourceWebUrl(thought.source_url);
  if (thought.source_title) {
    return (
      <aside aria-label="Source attribution" className="thought-attribution mt-8 border-t border-line pt-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted">Based on a publisher feed</p>
        <p className="mt-2 text-sm text-ink">{thought.source_title}</p>
        <p className="mt-1 text-sm text-muted">
          {[thought.author, thought.source_name, thought.source_published_at &&
            new Date(thought.source_published_at).toLocaleDateString()].filter(Boolean).join(" · ")}
        </p>
        {url && <a className="mt-3 inline-flex text-sm text-accent-ink" href={url}
          target="_blank" rel="noopener noreferrer">View original →</a>}
      </aside>
    );
  }
  const sourceLabel = thought.source_name || "the original publication";
  const byline = thought.author
    ? `${thought.author}${thought.source_name ? ` · ${thought.source_name}` : ""}`
    : sourceLabel;

  return (
    <aside
      className="thought-attribution mt-8 border-t border-line pt-4"
      aria-label="Source attribution"
    >
      <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted">
        Caveat
      </p>
      <p className="mt-2 text-xs leading-relaxed text-muted">
        This is a curated reflection for DailyMark readers — not a reprint of
        the original work. Ideas and guidance belong to their authors. Credit:{" "}
        <span className="text-ink-soft">{byline}</span>.
        {thought.source_url ? " Please read and support the source." : ""}
      </p>
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="mt-3 inline-flex text-sm font-medium text-accent-ink hover:text-accent"
        >
          View original →
        </a>
      )}
    </aside>
  );
}
