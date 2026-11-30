"use client";

import { applyText, linesToText, textProblems, type DraftLine, type Lyrics } from "@swarsangam/shared";
import { useEffect, useMemo, useState } from "react";

import type { SaveState } from "@/lib/lyrics/useLyricsDocument";

interface Props {
  lyrics: Lyrics;
  save: (lines: DraftLine[]) => Promise<Lyrics>;
  saveState: SaveState;
  saveError: string | null;
  onReload: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

const PLACEHOLDER = `पहली पंक्ति के शब्द
दूसरी पंक्ति

One line per sung line. Leave a blank line between verses.`;

export function LyricsTextEditor({ lyrics, save, saveState, saveError, onReload, onDirtyChange }: Props) {
  const savedText = useMemo(() => linesToText(lyrics.lines), [lyrics]);
  const [text, setText] = useState(savedText);
  const [confirmLoss, setConfirmLoss] = useState(false);

  const preview = useMemo(() => applyText(text, lyrics.lines), [text, lyrics]);
  const normalized = useMemo(() => linesToText(preview.lines), [preview]);
  const dirty = normalized !== savedText;
  const problems = useMemo(() => textProblems(preview.lines), [preview]);
  const wordCount = preview.lines.reduce((total, line) => total + line.words.length, 0);
  const keptTimings = preview.lines.reduce(
    (total, line) => total + line.words.filter((word) => word.start !== null).length,
    0,
  );

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => setConfirmLoss(false), [text]);

  const submit = async () => {
    if (!dirty || problems.length || saveState === "saving") return;
    if (preview.lostTimings > 0 && !confirmLoss) {
      setConfirmLoss(true);
      return;
    }
    try {
      const saved = await save(preview.lines);
      setText(linesToText(saved.lines));
      setConfirmLoss(false);
    } catch {
      // Shown from saveError.
    }
  };

  // Ctrl+S saves.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void submit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
      <div className="flex flex-col gap-3">
        <label htmlFor="lyrics-text" className="sr-only">
          Lyrics
        </label>
        <textarea
          id="lyrics-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={PLACEHOLDER}
          spellCheck={false}
          rows={18}
          className="border-line bg-surface/80 text-cream placeholder:text-muted/60 focus:border-saffron font-display min-h-[24rem] w-full resize-y rounded-2xl border p-5 text-xl leading-relaxed outline-none"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn btn-primary"
            onClick={submit}
            disabled={!dirty || problems.length > 0 || saveState === "saving"}
          >
            {saveState === "saving" ? "Saving…" : confirmLoss ? "Save anyway" : "Save lyrics"}
          </button>
          {dirty && (
            <button type="button" className="btn btn-ghost" onClick={() => setText(savedText)}>
              Discard changes
            </button>
          )}
          <span className="text-muted text-sm" role="status">
            {dirty ? "Unsaved changes · Ctrl+S saves" : lyrics.revision ? "Saved" : ""}
          </span>
        </div>
        {confirmLoss && (
          <p role="alert" className="text-saffron text-sm">
            {preview.lostTimings === 1
              ? "1 timed word was removed or rewritten, so its timing will be lost."
              : `${preview.lostTimings} timed words were removed or rewritten, so their timings will be lost.`}{" "}
            Other words keep their timings.
          </p>
        )}
        {problems.map((problem) => (
          <p key={problem} role="alert" className="text-danger text-sm">
            {problem}
          </p>
        ))}
        {saveError && (
          <p role="alert" className="text-danger text-sm">
            {saveError}{" "}
            {saveState === "conflict" && (
              <button type="button" className="underline" onClick={onReload}>
                Reload the latest version (your unsaved changes here are discarded)
              </button>
            )}
          </p>
        )}
      </div>

      <aside className="panel flex h-fit flex-col gap-4 p-5 text-sm">
        <dl className="grid grid-cols-[1fr_auto] gap-y-1">
          <dt className="text-muted">Lines</dt>
          <dd className="tabular-nums">{preview.lines.length}</dd>
          <dt className="text-muted">Words</dt>
          <dd className="tabular-nums">{wordCount}</dd>
          <dt className="text-muted">Timed words</dt>
          <dd className="tabular-nums">{keptTimings}</dd>
        </dl>
        <div className="text-muted flex flex-col gap-2 leading-relaxed">
          <p>Write one line for each line that is sung. A blank line starts a new verse.</p>
          <p>
            Words are separated by spaces and timed one by one. Punctuation such as । or ॥ on its own
            joins the word before it.
          </p>
          <p>
            Any script works: Hindi, Sanskrit, English and others. Type with your keyboard&apos;s input
            method or paste the text.
          </p>
          <p>
            Editing keeps the timing of words you did not change, so you can correct a word after
            timing the song.
          </p>
        </div>
      </aside>
    </div>
  );
}
