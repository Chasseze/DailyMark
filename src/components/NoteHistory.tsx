import { useState } from "react";
import { requireSupabase, errorMessage } from "../lib/supabase";
import { useNotes } from "../context/notes-context";
import type { NoteRow } from "../lib/database.types";
export default function NoteHistory({
  noteId,
  onRestore,
}: {
  noteId: string;
  onRestore: () => void;
}) {
  const { patchNote } = useNotes();
  const [rows, setRows] = useState<
    { id: string; snapshot: NoteRow; created_at: string }[]
  >([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setOpen(true);
    setBusy(true);
    try {
      const { data, error } = await requireSupabase()
        .from("note_versions")
        .select("*")
        .eq("note_id", noteId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      setRows(data ?? []);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    // A quiet footer, not a second card: history is occasional, the note is
    // what the reader came for.
    <section className="mt-8 border-t border-line pt-3">
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : void load())}
        aria-expanded={open}
        className="-ml-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink"
      >
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v3.5h3.5M12 8v4l2.5 2" />
        </svg>
        Version history
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-muted">
            Up to 50 previous edits. Restore keeps the current version in
            history.
          </p>
          {busy && <p role="status" className="text-sm text-muted">Loading…</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          {!busy && !rows.length && <p className="text-sm text-muted">No previous versions yet.</p>}
          {rows.map((row) => (
            <details key={row.id}>
              <summary className="cursor-pointer text-sm text-ink-soft">
                {new Date(row.created_at).toLocaleString()} ·{" "}
                {row.snapshot.title || "Untitled"}
              </summary>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-sm">
                {row.snapshot.content}
              </pre>
              <button
                type="button"
                disabled={busy}
                className="mt-2 rounded-lg bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-surface-3 disabled:opacity-50"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await patchNote(noteId, {
                      title: row.snapshot.title,
                      content: row.snapshot.content,
                      tags: row.snapshot.tags,
                    });
                    onRestore();
                  } catch (e) {
                    setError(errorMessage(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Restore this version
              </button>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
