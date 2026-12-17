import { useDeferredValue, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import Markdown from "./Markdown";
import MarkdownHighlight from "./MarkdownHighlight";
import MarkdownToolbar, { type MdCommand } from "./MarkdownToolbar";
import NoteScanCapture from "./NoteScanCapture";
import { useAuth } from "../context/auth-context";
import { hasRichFormatting, htmlToMarkdown } from "../lib/html-to-markdown";
import { looksLikeMarkdown } from "../lib/markdown";
import { uploadNoteImage } from "../lib/note-images";
import { errorMessage } from "../lib/supabase";
import {
  BULLET,
  NUMBERED,
  QUOTE,
  TASK,
  applyMdEdit,
  continueList,
  heading,
  inListContext,
  indentLines,
  insertCodeBlock,
  insertImage,
  insertLink,
  insertStandaloneImage,
  insertTable,
  insertWikiLink,
  pasteMarkdown,
  toggleLines,
  toggleTaskAtLine,
  toggleWrap,
  type MdEdit,
} from "../lib/markdown-edit";

interface Props {
  content: string;
  onChange: (content: string) => void;
  /** When set, the image toolbar can upload into Storage for this note. */
  noteId?: string;
  /** Enables `[[Note title]]` resolution in the rich preview. */
  notes?: ReadonlyArray<{ id: string; title: string }>;
}

type View = "live" | "source" | "preview";

const VIEWS: { id: View; label: string }[] = [
  { id: "source", label: "Write" },
  { id: "live", label: "Split" },
  { id: "preview", label: "Preview" },
];

const SHORTCUTS: Record<string, MdCommand> = { b: "bold", i: "italic", k: "link", e: "code" };

function editFor(command: MdCommand, value: string, start: number, end: number): MdEdit {
  switch (command) {
    case "bold":
      return toggleWrap(value, start, end, "**");
    case "italic":
      return toggleWrap(value, start, end, "*");
    case "strike":
      return toggleWrap(value, start, end, "~~");
    case "h1":
      return toggleLines(value, start, end, heading(1));
    case "h2":
      return toggleLines(value, start, end, heading(2));
    case "bullet":
      return toggleLines(value, start, end, BULLET);
    case "numbered":
      return toggleLines(value, start, end, NUMBERED);
    case "task":
      return toggleLines(value, start, end, TASK);
    case "quote":
      return toggleLines(value, start, end, QUOTE);
    case "code": {
      const selected = value.slice(start, end);
      return selected && !selected.includes("\n")
        ? toggleWrap(value, start, end, "`")
        : insertCodeBlock(value, start, end);
    }
    case "link":
      return insertLink(value, start, end);
    case "noteLink":
      return insertWikiLink(value, start, end);
    case "image":
      // Handled asynchronously in the editor (file picker / upload).
      return insertImage(value, start, end, "https://", "image");
    case "scan":
      return insertImage(value, start, end, "https://", "scan");
    case "table":
      return insertTable(value, start, end);
  }
}

/**
 * Replaces the current selection through the browser's own editing pipeline, so
 * ⌘Z still undoes a toolbar action — assigning the value straight to state
 * would throw the textarea's undo history away. Returns false when the command
 * isn't available and the caller has to fall back to a plain state update.
 */
function insertOverSelection(text: string): boolean {
  try {
    // Inserting an empty string is a no-op, so deletions use `delete`.
    return text ? document.execCommand("insertText", false, text) : document.execCommand("delete");
  } catch {
    return false;
  }
}

export default function MarkdownEditor({ content, onChange, noteId, notes }: Props) {
  const { user } = useAuth();
  // Start in the calmest mode: writing should feel like a page, not a dashboard.
  const [view, setView] = useState<View>("source");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const pendingSelection = useRef<[number, number] | null>(null);

  // Selection has to be restored after React has committed the new value, or
  // the caret snaps back to wherever the re-render left it.
  useEffect(() => {
    const el = areaRef.current;
    const selection = pendingSelection.current;
    if (!el || !selection) return;
    pendingSelection.current = null;
    el.setSelectionRange(selection[0], selection[1]);
  }, [content]);

  const apply = (edit: MdEdit) => {
    const el = areaRef.current;
    if (!el) return;

    el.focus();
    el.setSelectionRange(edit.start, edit.end);
    pendingSelection.current = [edit.selectionStart, edit.selectionEnd];

    if (!insertOverSelection(edit.text)) onChange(applyMdEdit(el.value, edit));

    el.setSelectionRange(edit.selectionStart, edit.selectionEnd);
  };

  const openDeviceCamera = () => {
    setScanOpen(false);
    cameraRef.current?.click();
  };

  const runCommand = (command: MdCommand) => {
    if (command === "image") {
      if (noteId && user) {
        fileRef.current?.click();
        return;
      }
      const el = areaRef.current;
      if (!el) return;
      apply(insertImage(el.value, el.selectionStart, el.selectionEnd, "https://", "image"));
      return;
    }
    if (command === "scan") {
      if (!noteId || !user) {
        setUploadError("Sign in to scan or take a photo for this note.");
        return;
      }
      const coarse = window.matchMedia("(pointer: coarse)").matches;
      if (coarse) {
        openDeviceCamera();
        return;
      }
      setScanOpen(true);
      return;
    }
    const el = areaRef.current;
    if (!el) return;
    apply(editFor(command, el.value, el.selectionStart, el.selectionEnd));
  };

  const handleImageFile = async (file: File | undefined) => {
    if (!file || !noteId || !user) return;
    setUploadError(null);
    setUploading(true);
    try {
      const url = await uploadNoteImage(user.id, noteId, file);
      const el = areaRef.current;
      if (!el) {
        onChange(content + (content.endsWith("\n") || !content ? "" : "\n") + `![${file.name}](${url})\n`);
        return;
      }
      const alt = file.name.replace(/\.[^.]+$/, "") || "image";
      apply(insertStandaloneImage(el.value, el.selectionStart, el.selectionEnd, url, alt));
    } catch (err) {
      setUploadError(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    const mod = event.metaKey || event.ctrlKey;

    if (mod && !event.altKey) {
      const command = SHORTCUTS[event.key.toLowerCase()];
      if (command) {
        event.preventDefault();
        runCommand(command);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey && !mod && el.selectionStart === el.selectionEnd) {
      const edit = continueList(el.value, el.selectionStart);
      if (edit) {
        event.preventDefault();
        apply(edit);
      }
      return;
    }

    // Tab only steals focus when there's a list to indent, so keyboard users can
    // still leave the editor.
    if (event.key === "Tab" && inListContext(el.value, el.selectionStart, el.selectionEnd)) {
      event.preventDefault();
      apply(indentLines(el.value, el.selectionStart, el.selectionEnd, event.shiftKey ? -1 : 1));
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    const { selectionStart: start, selectionEnd: end } = el;
    const plain = event.clipboardData.getData("text/plain");
    const html = event.clipboardData.getData("text/html");
    const image = [...event.clipboardData.items].find((item) => item.type.startsWith("image/"));

    if (image && noteId && user) {
      const file = image.getAsFile();
      if (file) {
        event.preventDefault();
        void handleImageFile(file);
        return;
      }
    }

    // A URL dropped onto selected text becomes a link around that text.
    if (plain && start !== end && /^(?:https?:\/\/|mailto:)\S+$/i.test(plain.trim())) {
      event.preventDefault();
      apply(insertLink(el.value, start, end, plain.trim()));
      return;
    }

    // Rich text from another app arrives as HTML: keep the formatting by
    // converting it, unless the plain flavour is already Markdown.
    if (!html || !hasRichFormatting(html) || looksLikeMarkdown(plain)) return;

    const markdown = htmlToMarkdown(html);
    if (!markdown || markdown === plain.trim()) return;

    event.preventDefault();
    apply(pasteMarkdown(el.value, start, end, markdown));
  };

  const handleToggleTask = (line: number) => {
    const next = toggleTaskAtLine(content, line);
    if (next !== null) onChange(next);
  };

  const showSource = view !== "preview";
  const showRich = view !== "source";
  // Keep the textarea live; defer the expensive remark render so typing stays smooth.
  const deferredContent = useDeferredValue(content);
  const richContent = view === "live" ? deferredContent : content;

  return (
    <div>
      <div className="editor-mode-switch mb-3 flex w-fit gap-1 rounded-xl p-1">
        {VIEWS.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => setView(option.id)}
            aria-pressed={view === option.id}
            className={
              "flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-all " +
              (view === option.id
                ? "bg-accent-soft text-accent-ink"
                : "text-muted hover:text-ink-soft")
            }
          >
            {option.label}
          </button>
        ))}
      </div>

      {showSource && <MarkdownToolbar onCommand={runCommand} disabled={uploading} />}
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          void handleImageFile(file);
        }}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          void handleImageFile(file);
        }}
      />
      {/* Mounted only while open so closing the sheet drops the camera stream
          and the capture state with it, instead of resetting them by hand. */}
      {scanOpen && (
        <NoteScanCapture
          onClose={() => setScanOpen(false)}
          onCapture={(file) => void handleImageFile(file)}
          onUseDeviceCamera={openDeviceCamera}
        />
      )}
      {uploading && (
        <p className="mb-2 text-xs text-accent-ink">Compressing and adding the photo…</p>
      )}
      {uploadError && (
        <p className="mb-2 text-xs text-danger">{uploadError}</p>
      )}

      <div className={view === "live" ? "grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2" : "block min-w-0"}>
        {showSource && (
          <div className="min-w-0">
            {view === "live" && <PaneLabel>Markdown</PaneLabel>}
            <div className="md-editor-surface editor-writing-surface rounded-2xl focus-within:border-accent/50">
              <MarkdownHighlight source={content} />
              <textarea
                ref={areaRef}
                value={content}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder="Start writing…"
                aria-label="Note content in Markdown"
                spellCheck
                className="md-editor-input placeholder-faint"
              />
            </div>
          </div>
        )}

        {showRich && (
          <div className="min-w-0">
            {view === "live" && <PaneLabel>Rich text</PaneLabel>}
            <div className="editor-preview-surface min-h-[14rem] min-w-0 overflow-x-clip rounded-2xl p-5 text-base leading-relaxed text-ink-soft">
              {richContent.trim() ? (
                <Markdown notes={notes} onToggleTask={handleToggleTask}>
                  {richContent}
                </Markdown>
              ) : (
                <p className="italic text-muted">Rich text appears here as you type…</p>
              )}
            </div>
          </div>
        )}
      </div>

      <details className="mt-3 text-sm leading-relaxed text-muted">
        <summary className="w-fit cursor-pointer py-1 font-medium hover:text-ink">Writing tips</summary>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>Press Ctrl+S or ⌘S to save and keep writing.</li>
          <li>Choose Split to see a formatted preview as you type.</li>
          <li>Paste formatted text to convert it to Markdown. Press Enter to continue a list.</li>
          <li>Type <code>[[Exact title]]</code> or choose Note link to link to another note.</li>
        </ul>
      </details>
    </div>
  );
}

function PaneLabel({ children }: { children: string }) {
  return (
    <p className="mb-1 px-1 text-xs font-medium uppercase tracking-wider text-muted">
      {children}
    </p>
  );
}
