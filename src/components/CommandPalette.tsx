import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useNotes } from "../context/notes-context";
import { NAV_ITEMS } from "./nav-items";

export default function CommandPalette() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const { notes, addNote } = useNotes();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => {
    setQuery("");
    setError("");
    setIsOpen(true);
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (
          (e.target as HTMLElement)?.closest(
            "textarea,input,[contenteditable=true]",
          )
        )
          return;
        e.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () =>
      document.documentElement.style.setProperty(
        "--cmdk-vh",
        `${Math.round(vv.height)}px`,
      );
    sync();
    vv.addEventListener("resize", sync);
    return () => vv.removeEventListener("resize", sync);
  }, []);
  const go = (to: string) => {
    dialog.current?.close();
    navigate(to);
  };
  const q = query.trim().toLowerCase();
  const showNewNote = !q || q === "new note";
  const places = useMemo(
    () => NAV_ITEMS.filter((n) => n.label.toLowerCase().includes(q)),
    [q],
  );
  const hits = useMemo(
    () => {
      if (!isOpen) return [];
      const matches = [];
      for (const note of notes) {
        if (note.deleted_at) continue;
        if (!q || (note.title + " " + note.preview).toLowerCase().includes(q))
          matches.push(note);
        if (matches.length === 30) break;
      }
      return matches;
    },
    [isOpen, notes, q],
  );
  return (
    <>
      <button type="button" onClick={open} className="cmdk-trigger">
        <svg
          viewBox="0 0 24 24"
          className="h-4 w-4 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="6.5" />
          <path strokeLinecap="round" d="m16.5 16.5 3 3" />
        </svg>
        <span className="sm:hidden">Search</span>
        <span className="hidden sm:inline">Search &amp; commands</span>
        <kbd className="cmdk-trigger__kbd">{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <dialog
        ref={dialog}
        aria-label="Search and commands"
        className="cmdk"
        onClose={() => setIsOpen(false)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
          const target = event.target as HTMLElement;
          const input = event.currentTarget.querySelector("input");
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".cmdk__row:enabled"));
          if (target === input && event.key === "Enter" && q) {
            event.preventDefault();
            rows[0]?.click();
            return;
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const index = rows.findIndex((row) => row === target);
          if (index === -1) {
            (event.key === "ArrowDown" ? rows[0] : rows.at(-1))?.focus();
          } else {
            (rows[index + (event.key === "ArrowDown" ? 1 : -1)] ?? input)?.focus();
          }
        }}
      >
        <div className="cmdk__bar">
          <svg
            viewBox="0 0 24 24"
            className="h-4 w-4 shrink-0 text-muted"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path strokeLinecap="round" d="m16.5 16.5 3 3" />
          </svg>
          <input
            aria-label="Find notes or commands"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find notes or commands…"
            className="cmdk__input"
          />
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="cmdk__close"
          >
            Close
          </button>
        </div>
        {error && (
          <p role="alert" className="cmdk__error">
            {error}
          </p>
        )}
        <div className="cmdk__results">
          {showNewNote && (
            <>
              <p className="cmdk__group">Actions</p>
              <button
                type="button"
                disabled={busy}
                className="cmdk__row"
                onClick={async () => {
                  setBusy(true);
                  try {
                    const n = await addNote({
                      title: "",
                      content: "",
                      tags: [],
                      notebook_id: null,
                      is_pinned: false,
                    });
                    go(`/notes/${n.id}/edit`);
                  } catch {
                    setError("Could not create a note. Try again.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <span className="cmdk__row-title">New note</span>
                <span className="cmdk__row-meta">Blank page</span>
              </button>
            </>
          )}

          {hits.length > 0 && <p className="cmdk__group">Notes</p>}
          {hits.map((n) => (
            <button
              type="button"
              className="cmdk__row"
              key={n.id}
              onClick={() => go(`/notes/${n.id}`)}
            >
              <span className="cmdk__row-title">{n.title || "Untitled"}</span>
              {n.preview && (
                <span className="cmdk__row-meta">{n.preview.slice(0, 80)}</span>
              )}
            </button>
          ))}

          {places.length > 0 && <p className="cmdk__group">Go to</p>}
          {places.map((n) => (
            <button
              type="button"
              className="cmdk__row"
              key={n.to}
              onClick={() => go(n.to)}
            >
              <span className="cmdk__row-title">{n.label}</span>
              <span className="cmdk__row-meta">{n.to}</span>
            </button>
          ))}

          {q && !showNewNote && places.length === 0 && hits.length === 0 && (
            <p className="cmdk__empty">Nothing matched “{query.trim()}”.</p>
          )}
        </div>
      </dialog>
    </>
  );
}
