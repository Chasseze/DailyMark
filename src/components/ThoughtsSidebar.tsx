import { useEffect, useMemo, useState } from "react";
import { NavLink, useNavigate, useParams } from "react-router-dom";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { useThoughts, type ThoughtsShelf } from "../context/thoughts-context";
import { weekOf } from "../lib/discovery";
import type { Thought } from "../lib/types";
import ThoughtsLoadError from "./ThoughtsLoadError";

function openingLines(preview: string): string {
  const plain = preview.trim();
  if (!plain) return "";
  return plain.replace(/([.!?])\s+/g, "$1\n");
}

export default function ThoughtsSidebar() {
  const {
    featured,
    saved,
    catalog,
    pinned: personalPin,
    bookmarkIds,
    sources,
    loading,
    error,
    rotationHint,
  } = useThoughts();
  const { id: selectedId } = useParams<{ id?: string }>();
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(30);
  const [activeCollection, setActiveCollection] = useState<string | null>(null);
  const [shelf, setShelf] = useState<ThoughtsShelf>("live");

  const shelfList =
    shelf === "live" ? featured : shelf === "saved" ? saved : catalog;

  const collections = useMemo(() => {
    const set = new Set<string>();
    for (const thought of shelfList) {
      if (thought.collection) set.add(thought.collection);
    }
    return [...set].sort();
  }, [shelfList]);

  const filtered = useMemo(() => {
    let list = shelfList;
    if (activeCollection) {
      list = list.filter((t) => t.collection === activeCollection);
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.content.toLowerCase().includes(q) ||
          t.source_title?.toLowerCase().includes(q) ||
          t.author.toLowerCase().includes(q) ||
          t.source_name.toLowerCase().includes(q) ||
          t.collection.toLowerCase().includes(q) ||
          t.tags.some((tag) => tag.toLowerCase().includes(q)),
      );
    }
    return list;
  }, [shelfList, activeCollection, search]);

  const week = weekOf(new Date());
  const pinned = personalPin ?? catalog.find((item) => item.featured_week === week);
  // Pinned only stays on Live while it is still fresh and unsaved.
  const showPinnedCard =
    shelf === "live" &&
    pinned != null &&
    filtered.includes(pinned) &&
    !bookmarkIds.has(pinned.id);
  const listItems =
    showPinnedCard && pinned
      ? filtered.filter((t) => t.id !== pinned.id)
      : filtered;
  const hasContent = listItems.length > 0 || showPinnedCard;

  // Same as Notes: from lg up, open the top card instead of leaving the
  // reading pane blank. Phones keep the list as their landing view.
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const firstId = showPinnedCard && pinned ? pinned.id : listItems[0]?.id;
  useEffect(() => {
    if (isDesktop && !selectedId && !loading && firstId)
      navigate("/thoughts/" + firstId, { replace: true });
  }, [isDesktop, selectedId, loading, firstId, navigate]);

  return (
    <aside className="notes-sidebar">
      <div className="px-4 pt-6">
        <div className="mb-5">
          <h1 className="page-title text-ink">Thoughts</h1>
          <p className="mt-2 text-sm text-muted">
            {loading
              ? "Loading…"
              : shelf === "live"
                ? `Live feed · ${rotationHint}`
                : shelf === "saved"
                  ? `${saved.length} saved`
                  : `Library · ${catalog.length} pieces`}
          </p>
        </div>

        <div className="mb-3 flex gap-1.5">
          <button
            type="button"
            onClick={() => {
              setVisible(30);
              setShelf("live");
              setActiveCollection(null);
            }}
            className={
              "flex-1 rounded-xl px-2 py-2 text-xs font-semibold transition-colors " +
              (shelf === "live"
                ? "bg-accent-soft text-accent-ink"
                : "bg-surface text-muted hover:text-ink-soft")
            }
          >
            Live
          </button>
          <button
            type="button"
            onClick={() => {
              setVisible(30);
              setShelf("saved");
              setActiveCollection(null);
            }}
            className={
              "flex-1 rounded-xl px-2 py-2 text-xs font-semibold transition-colors " +
              (shelf === "saved"
                ? "bg-accent-soft text-accent-ink"
                : "bg-surface text-muted hover:text-ink-soft")
            }
          >
            Saved{bookmarkIds.size > 0 ? ` · ${bookmarkIds.size}` : ""}
          </button>
          <button
            type="button"
            onClick={() => {
              setVisible(30);
              setShelf("library");
              setActiveCollection(null);
            }}
            className={
              "flex-1 rounded-xl px-2 py-2 text-xs font-semibold transition-colors " +
              (shelf === "library"
                ? "bg-accent-soft text-accent-ink"
                : "bg-surface text-muted hover:text-ink-soft")
            }
          >
            Library
          </button>
        </div>

        <div className="relative mb-3">
          <svg
            viewBox="0 0 24 24"
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path strokeLinecap="round" d="m16.5 16.5 3 3" />
          </svg>
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setVisible(30); }}
            placeholder={
              shelf === "live" ? "Search live feed…" : shelf === "library" ? "Search library…" : "Search saved…"
            }
            className="w-full rounded-xl border border-line bg-surface py-2.5 pl-10 pr-4 text-sm text-ink placeholder-faint focus:border-accent/50 focus:outline-none"
          />
        </div>

        {/* Scrolls sideways on a phone; on desktop it wraps, so no category is
            cut off mid-word with nothing to say the row scrolls. */}
        {collections.length > 0 && (
          <div className="mb-3 flex items-center gap-1.5 overflow-x-auto pb-0.5 lg:flex-wrap lg:overflow-visible">
            <button
              type="button"
              onClick={() => setActiveCollection(null)}
              className={
                "shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors " +
                (!activeCollection
                  ? "bg-accent-soft text-accent-ink"
                  : "text-muted hover:bg-surface-2 hover:text-ink-soft")
              }
            >
              All
            </button>
            {collections.map((collection) => (
              <button
                key={collection}
                type="button"
                onClick={() =>
                  setActiveCollection(
                    activeCollection === collection ? null : collection,
                  )
                }
                className={
                  "shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors " +
                  (activeCollection === collection
                    ? "bg-accent-soft text-accent-ink"
                    : "text-muted hover:bg-surface-2 hover:text-ink-soft")
                }
              >
                {collection}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <ThoughtsLoadError />

        {loading ? (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-28 rounded-2xl" />
            ))}
          </div>
        ) : !hasContent ? (
          <div className="glass mt-6 rounded-3xl px-4 py-10 text-center">
            <p className="text-sm font-semibold text-muted">
              {error ? "Could not load this shelf" : search || activeCollection
                ? "Nothing matched"
                : shelf === "saved"
                  ? "Nothing saved yet"
                  : "No live drops right now"}
            </p>
            {shelf === "saved" && !error && !search && !activeCollection && (
              <p className="mt-2 text-xs text-muted">
                Open a live piece and tap Save — it leaves Live and stays here.
              </p>
            )}
            {shelf === "live" && !search && !activeCollection && (
              <p className="mt-2 text-xs text-muted">
                New reflections stay here for two days. Find earlier pieces in the Library.
              </p>
            )}
          </div>
        ) : (
          <nav
            className="notes-file-list"
            aria-label={shelf === "live" ? "Live thoughts" : shelf === "saved" ? "Saved thoughts" : "Thought library"}
          >
            {showPinnedCard && pinned && (
              <PinnedThoughtCard
                thought={pinned}
                selectedId={selectedId}
                bookmarkIds={bookmarkIds}
              />
            )}
            {listItems.slice(0, visible).map((thought) => (
              <ThoughtCard
                key={thought.id}
                thought={thought}
                selectedId={selectedId}
                bookmarked={bookmarkIds.has(thought.id)}
                hasPersonalVersion={Boolean(sources.get(thought.id)?.note_id)}
              />
            ))}
            {listItems.length > visible && (
              <button type="button" className="rounded-xl bg-surface py-3 text-sm text-accent-ink"
                onClick={() => setVisible((n) => n + 30)}>
                Show more
              </button>
            )}
          </nav>
        )}
      </div>
    </aside>
  );
}

function PinnedThoughtCard({
  thought,
  selectedId,
  bookmarkIds,
}: {
  thought: Thought;
  selectedId?: string;
  bookmarkIds: ReadonlySet<string>;
}) {
  const active = selectedId === thought.id;
  const preview = openingLines(thought.preview || thought.content);
  const bookmarked = bookmarkIds.has(thought.id);

  return (
    <NavLink
      to={"/thoughts/" + thought.id}
      className="notes-file-card"
      data-active={active ? "true" : "false"}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="rounded-md bg-accent-soft px-2 py-0.5 text-xs font-semibold uppercase tracking-wider text-accent-ink">
          Thought of the week
        </span>
        {bookmarked && (
          <span
            className="shrink-0 text-accent-ink"
            aria-label="Saved"
            title="Saved"
          >
            <BookmarkGlyph filled />
          </span>
        )}
      </div>
      <h3 className="truncate text-sm font-semibold tracking-tight text-ink">
        {thought.title}
      </h3>
      {thought.collection ? (
        <p className="mt-1 text-xs font-medium uppercase tracking-[0.08em] text-muted">
          {thought.collection}
        </p>
      ) : null}
      {preview ? (
        <p className="notes-file-card__preview mt-2 text-xs leading-relaxed text-muted">
          {preview}
        </p>
      ) : null}
    </NavLink>
  );
}

function ThoughtCard({
  thought,
  selectedId,
  bookmarked,
  hasPersonalVersion,
}: {
  thought: Thought;
  selectedId?: string;
  bookmarked: boolean;
  hasPersonalVersion: boolean;
}) {
  const active = selectedId === thought.id;
  const preview = openingLines(thought.preview || thought.content);
  const date = new Date(thought.published_at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <NavLink
      to={"/thoughts/" + thought.id}
      className="notes-file-card"
      data-active={active ? "true" : "false"}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight text-ink">
          {thought.title}
        </h3>
        {bookmarked && (
          <span
            className="mt-0.5 shrink-0 text-accent-ink"
            aria-label="Saved"
            title="Saved"
          >
            <BookmarkGlyph filled />
          </span>
        )}
      </div>

      <p className="mt-1 text-xs font-medium uppercase tracking-[0.08em] text-muted">
        {date}
        {thought.source_title ? ` · ${thought.source_name}` : thought.author ? ` · ${thought.author}` : ""}
        {thought.collection ? ` · ${thought.collection}` : ""}
      </p>

      {hasPersonalVersion && (
        <p className="mt-2 text-xs font-medium text-accent-ink">
          My version available
        </p>
      )}

      {thought.tags.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {thought.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent-ink"
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      {preview ? (
        <p className="notes-file-card__preview mt-2 text-xs leading-relaxed text-muted">
          {preview}
        </p>
      ) : (
        <p className="mt-2 text-xs italic text-muted">No preview</p>
      )}
    </NavLink>
  );
}

function BookmarkGlyph({ filled }: { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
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
