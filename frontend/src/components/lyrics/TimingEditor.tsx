"use client";

import {
  buildTimeline,
  clearAllTimings,
  clearWord,
  endWord,
  formatTime,
  locate,
  nudgeWord,
  setWordEdge,
  shiftAllTimings,
  tapWord,
  timingProblems,
  type DraftLine,
  type Lyrics,
  type Media,
} from "@swarsangam/shared";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { TransportBar } from "@/components/player/TransportBar";
import { api } from "@/lib/api";
import { useMediaState } from "@/lib/audio/useMediaState";
import type { SaveState } from "@/lib/lyrics/useLyricsDocument";

import { LiveLyrics } from "./LiveLyrics";

interface Props {
  media: Media;
  lyrics: Lyrics;
  save: (lines: DraftLine[]) => Promise<Lyrics>;
  saveState: SaveState;
  saveError: string | null;
  onReload: () => void;
  onDirtyChange: (dirty: boolean) => void;
  /** Ids of words that automatic timing marked for checking. */
  review?: readonly string[];
  /** Shown above the selected word, such as the automatic timing panel. */
  aside?: ReactNode;
}

interface Snapshot {
  lines: DraftLine[];
  selected: number;
  open: string | null;
}

const NO_REVIEW: readonly string[] = [];
const SPEEDS = [0.5, 0.75, 1];
const SEEK_STEP = 2;
const PREROLL = 1.5;
const AUTOSAVE_MS = 800;
const HISTORY_LIMIT = 200;

export function TimingEditor({
  media,
  lyrics,
  save,
  saveState,
  saveError,
  onReload,
  onDirtyChange,
  review = NO_REVIEW,
  aside,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const clock = useMediaState(videoRef);
  const duration = media.duration_seconds;

  const [lines, setLines] = useState<DraftLine[]>(() => lyrics.lines);
  const words = useMemo(() => lines.flatMap((line) => line.words), [lines]);
  const [selected, setSelected] = useState(() => {
    const first = lyrics.lines.flatMap((line) => line.words).findIndex((word) => word.start === null);
    return first < 0 ? 0 : first;
  });
  const [open, setOpen] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "info" | "warn" } | null>(null);
  const [speed, setSpeed] = useState(1);
  const history = useRef<Snapshot[]>([]);
  const [canUndo, setCanUndo] = useState(false);

  // Unsaved edits are saved shortly after they stop.
  const [savedLines, setSavedLines] = useState<DraftLine[]>(lines);
  const dirty = lines !== savedLines;
  /** Lines whose save failed: not retried automatically, only after the next edit or Retry. */
  const failed = useRef<DraftLine[] | null>(null);
  const saveNow = useCallback(
    (toSave: DraftLine[]) =>
      save(toSave).then(
        () => setSavedLines(toSave),
        () => {
          failed.current = toSave; // the reason is shown from saveError
        },
      ),
    [save],
  );
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty || saveState === "conflict" || failed.current === lines) return;
    const timer = setTimeout(() => void saveNow(lines), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [lines, dirty, saveNow, saveState]);

  // Marks clear as words are corrected.
  const [toCheck, setToCheck] = useState<ReadonlySet<string>>(() => new Set(review));
  useEffect(() => setToCheck(new Set(review)), [review]);
  const apply = useCallback(
    (next: DraftLine[], nextSelected: number, nextOpen: string | null) => {
      const edited = words[selected]?.id;
      if (edited && toCheck.has(edited)) {
        setToCheck((current) => {
          const remaining = new Set(current);
          remaining.delete(edited);
          return remaining;
        });
      }
      history.current.push({ lines, selected, open });
      if (history.current.length > HISTORY_LIMIT) history.current.shift();
      setCanUndo(true);
      setLines(next);
      setSelected(nextSelected);
      setOpen(nextOpen);
    },
    [lines, selected, open, words, toCheck],
  );

  const undo = useCallback(() => {
    const previous = history.current.pop();
    setCanUndo(history.current.length > 0);
    if (!previous) return;
    setLines(previous.lines);
    setSelected(previous.selected);
    setOpen(previous.open);
    setMessage(null);
  }, []);

  const now = () => videoRef.current?.currentTime ?? 0;

  const tap = useCallback(() => {
    if (selected >= words.length) {
      setMessage({ text: "Every word has been tapped. Select a word to time it again.", tone: "info" });
      return;
    }
    const result = tapWord(lines, selected, now(), open, duration);
    if (!result.ok) {
      setMessage({ text: result.reason, tone: "warn" });
      return;
    }
    apply(result.lines, Math.min(selected + 1, words.length), result.open);
    setMessage(
      result.cleared
        ? {
            text: `${result.cleared} later ${result.cleared === 1 ? "timing was" : "timings were"} cleared because ${result.cleared === 1 ? "it" : "they"} came before this tap. Undo with Ctrl+Z.`,
            tone: "warn",
          }
        : null,
    );
  }, [apply, duration, lines, open, selected, words.length]);

  const end = useCallback(() => {
    const time = now();
    let target = open ? words.findIndex((word) => word.id === open) : -1;
    if (target < 0) {
      const position = locate(buildTimeline(lines), time);
      target = position.reached;
    }
    if (target < 0) {
      setMessage({ text: "No word has started yet.", tone: "warn" });
      return;
    }
    const result = endWord(lines, target, time);
    if (!result.ok) {
      setMessage({ text: result.reason, tone: "warn" });
      return;
    }
    apply(result.lines, selected, null);
    setMessage(null);
  }, [apply, lines, open, selected, words]);

  const nudge = useCallback(
    (edge: "start" | "end", delta: number) => {
      apply(nudgeWord(lines, selected, edge, delta, duration), selected, null);
    },
    [apply, duration, lines, selected],
  );

  const playFrom = useCallback((sequence: number) => {
    const video = videoRef.current;
    const word = words[sequence];
    if (!video || !word) return;
    video.currentTime = Math.max(0, (word.start ?? video.currentTime) - PREROLL);
    void video.play();
  }, [words]);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) void video.play();
    else video.pause();
  }, []);

  const seek = useCallback((seconds: number) => {
    const video = videoRef.current;
    if (video) video.currentTime = Math.min(Math.max(0, seconds), duration);
  }, [duration]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, select, textarea")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        undo();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const key = event.key;
      // Enter activates a focused button; Space always plays or pauses, so a
      // focused Tap button is never pressed twice by accident.
      if (key === "Enter" && target?.closest("button")) return;
      if (key === " ") toggle();
      else if (key === "t" || key === "T") tap();
      else if (key === "e" || key === "E") end();
      else if (key === "ArrowLeft") seek(now() - SEEK_STEP);
      else if (key === "ArrowRight") seek(now() + SEEK_STEP);
      else if (key === "ArrowUp") setSelected((value) => Math.max(0, value - 1));
      else if (key === "ArrowDown") setSelected((value) => Math.min(words.length - 1, value + 1));
      else if (key === "Enter") playFrom(selected);
      else if (key === ",") nudge("start", -0.05);
      else if (key === ".") nudge("start", 0.05);
      else if (key === "<") nudge("end", -0.05);
      else if (key === ">") nudge("end", 0.05);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [end, nudge, playFrom, seek, selected, tap, toggle, undo, words.length]);

  // Keep the selected word in view.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-sequence="${selected}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const timeline = useMemo(() => buildTimeline(lines), [lines]);
  const sungNow = clock.paused ? null : locate(timeline, clock.time).word;
  const timedCount = words.filter((word) => word.start !== null).length;
  const problems = useMemo(() => timingProblems(lines, duration), [lines, duration]);
  const current = words[selected];
  const getTime = useCallback(() => videoRef.current?.currentTime ?? 0, []);

  if (!words.length) {
    return (
      <div className="panel text-muted p-8 text-center">
        Write the lyrics first, then come back here to time them.
      </div>
    );
  }

  let sequence = 0;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="border-line overflow-hidden rounded-3xl border bg-black">
          <video
            ref={videoRef}
            src={api.absoluteUrl(media.url)}
            playsInline
            preload="auto"
            onClick={toggle}
            className={`block w-full bg-black object-contain ${media.has_video ? "aspect-video max-h-[45vh]" : "h-0"}`}
          />
          <div className="bg-gradient-to-b from-black to-[#120c08]">
            <LiveLyrics lines={lines} getTime={getTime} />
          </div>
          <TransportBar
            time={clock.time}
            duration={clock.duration || duration}
            paused={clock.paused}
            disabled={false}
            onToggle={toggle}
            onSeek={seek}
            onRestart={() => {
              seek(0);
              void videoRef.current?.play();
            }}
            extra={
              <label className="text-muted flex items-center gap-2 text-sm">
                Speed
                <select
                  value={speed}
                  onChange={(event) => setSpeed(Number(event.target.value))}
                  className="border-line bg-ink text-cream rounded-lg border px-2 py-1"
                >
                  {SPEEDS.map((value) => (
                    <option key={value} value={value}>
                      {value === 1 ? "Normal" : `${value}×`}
                    </option>
                  ))}
                </select>
              </label>
            }
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn btn-primary min-w-40 text-base"
            onClick={tap}
            disabled={selected >= words.length}
          >
            Tap: “{current?.text ?? "done"}” starts
          </button>
          <button type="button" className="btn btn-ghost" onClick={end}>
            End word (E)
          </button>
          <button type="button" className="btn btn-ghost" onClick={undo} disabled={!canUndo}>
            Undo
          </button>
          <SaveStatus dirty={dirty} state={saveState} error={saveError} onRetry={() => void saveNow(lines)} onReload={onReload} />
        </div>
        {message && (
          <p role="status" className={`text-sm ${message.tone === "warn" ? "text-saffron" : "text-muted"}`}>
            {message.text}
          </p>
        )}
        {problems.map((problem) => (
          <p key={problem} role="alert" className="text-danger text-sm">
            {problem}
          </p>
        ))}

        <details className="text-muted text-sm">
          <summary className="cursor-pointer">How to time a song</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 leading-relaxed">
            <li>Play the song. Each time a word starts being sung, press <Kbd>T</Kbd> (or the Tap button).</li>
            <li>
              A word ends when the next one starts. Press <Kbd>E</Kbd> to end a word earlier, for example
              before a pause.
            </li>
            <li>Slow the song to 0.75× or 0.5× for fast passages; the pitch stays the same.</li>
            <li>
              To fix a word, click it, then use the adjust buttons or <Kbd>,</Kbd> <Kbd>.</Kbd> (start)
              and <Kbd>&lt;</Kbd> <Kbd>&gt;</Kbd> (end). <Kbd>Enter</Kbd> plays from just before it.
            </li>
            <li>
              To re-time from a word, click it and tap again from there. Changes save automatically.
            </li>
          </ol>
          <p className="mt-2">
            Keys: Space play or pause · ← → skip 2 s · ↑ ↓ previous or next word · Ctrl+Z undo
          </p>
        </details>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        {aside}
        {toCheck.size > 0 && (
          <button
            type="button"
            className="btn btn-ghost border-dashed border-amber-400/70 text-sm"
            onClick={() => {
              const order = words.map((word) => word.id);
              const after = order.findIndex((id, index) => index > selected && toCheck.has(id));
              const target = after >= 0 ? after : order.findIndex((id) => toCheck.has(id));
              if (target >= 0) {
                setSelected(target);
                playFrom(target);
              }
            }}
          >
            Next word to check ({toCheck.size})
          </button>
        )}
        {current && (
          <WordPanel
            text={current.text}
            start={current.start}
            end={current.end}
            onNudge={nudge}
            onSetNow={(edge) => apply(setWordEdge(lines, selected, edge, now(), duration), selected, null)}
            onPlay={() => playFrom(selected)}
            onClear={() => apply(clearWord(lines, selected), selected, null)}
          />
        )}

        <section className="panel flex min-h-0 flex-col p-4">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="font-display text-xl">Words</h2>
            <span className="text-muted text-xs tabular-nums">
              {timedCount} of {words.length} timed
            </span>
          </div>
          <div ref={listRef} className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto pr-1">
            {lines.map((line) => (
              <div key={line.id} className={`flex flex-wrap gap-1.5 ${line.stanza_start ? "mt-3" : ""}`}>
                {line.words.map((word) => {
                  const index = sequence++;
                  const isSelected = index === selected;
                  const isSung = index === sungNow;
                  const check = toCheck.has(word.id);
                  return (
                    <button
                      key={word.id}
                      type="button"
                      data-sequence={index}
                      onClick={() => setSelected(index)}
                      aria-pressed={isSelected}
                      className={`flex flex-col items-start rounded-lg border px-2 py-1 text-left transition-colors ${
                        isSelected
                          ? "border-saffron bg-saffron/15"
                          : isSung
                            ? "border-ember/70 bg-ember/15"
                            : check
                              ? "border-dashed border-amber-400/80 hover:bg-raised"
                              : "border-line hover:bg-raised"
                      }`}
                      title={check ? "Check this word: automatic timing was unsure" : undefined}
                    >
                      <span className="font-display text-base leading-snug">{word.text}</span>
                      <span
                        className={`text-[0.65rem] tabular-nums ${word.start === null ? "text-muted/60" : "text-muted"}`}
                      >
                        {word.start === null ? "not timed" : formatTime(word.start)}
                        {check && <span className="text-amber-300"> · check</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </section>

        <section className="panel flex flex-wrap items-center gap-2 p-4 text-sm">
          <span className="text-muted mr-auto">All timings</span>
          <button
            type="button"
            className="btn btn-ghost px-3 py-1.5"
            onClick={() => shiftAll(-0.05)}
            disabled={!timedCount}
          >
            −50 ms
          </button>
          <button
            type="button"
            className="btn btn-ghost px-3 py-1.5"
            onClick={() => shiftAll(0.05)}
            disabled={!timedCount}
          >
            +50 ms
          </button>
          <button
            type="button"
            className="btn btn-ghost px-3 py-1.5"
            disabled={!timedCount}
            onClick={() => {
              if (window.confirm(`Clear the timing of all ${timedCount} timed words? You can undo this.`)) {
                apply(clearAllTimings(lines), 0, null);
              }
            }}
          >
            Clear all
          </button>
        </section>
      </div>
    </div>
  );

  function shiftAll(delta: number) {
    const result = shiftAllTimings(lines, delta, duration);
    if (result.applied === 0) {
      setMessage({ text: "The timings cannot move further in that direction.", tone: "warn" });
      return;
    }
    apply(result.lines, selected, null);
  }
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="border-line bg-raised rounded border px-1.5 py-0.5 font-mono text-xs">{children}</kbd>;
}

function SaveStatus({
  dirty,
  state,
  error,
  onRetry,
  onReload,
}: {
  dirty: boolean;
  state: SaveState;
  error: string | null;
  onRetry: () => void;
  onReload: () => void;
}) {
  if (state === "conflict") {
    return (
      <span role="alert" className="text-danger ml-auto text-sm">
        {error}{" "}
        <button type="button" className="underline" onClick={onReload}>
          Reload
        </button>
      </span>
    );
  }
  if (state === "error" && dirty) {
    return (
      <span role="alert" className="text-danger ml-auto text-sm">
        Not saved: {error}{" "}
        <button type="button" className="underline" onClick={onRetry}>
          Retry
        </button>
      </span>
    );
  }
  return (
    <span role="status" className="text-muted ml-auto text-sm">
      {state === "saving" ? "Saving…" : dirty ? "Unsaved changes" : "All changes saved"}
    </span>
  );
}

function WordPanel({
  text,
  start,
  end,
  onNudge,
  onSetNow,
  onPlay,
  onClear,
}: {
  text: string;
  start: number | null;
  end: number | null;
  onNudge: (edge: "start" | "end", delta: number) => void;
  onSetNow: (edge: "start" | "end") => void;
  onPlay: () => void;
  onClear: () => void;
}) {
  const timed = start !== null && end !== null;
  const small = "btn btn-ghost px-2.5 py-1 text-xs";
  const row = (edge: "start" | "end", value: number | null) => (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-muted w-10 text-xs capitalize">{edge}</span>
      <span className="w-16 text-sm tabular-nums">{value === null ? "—" : formatTime(value)}</span>
      {[-0.05, -0.01, 0.01, 0.05].map((delta) => (
        <button
          key={delta}
          type="button"
          className={small}
          disabled={!timed}
          onClick={() => onNudge(edge, delta)}
          aria-label={`Move ${edge} by ${Math.round(delta * 1000)} milliseconds`}
        >
          {delta > 0 ? "+" : "−"}
          {Math.abs(Math.round(delta * 1000))}
        </button>
      ))}
      <button type="button" className={small} disabled={!timed} onClick={() => onSetNow(edge)}>
        Now
      </button>
    </div>
  );
  return (
    <section className="panel flex flex-col gap-3 p-4" aria-label="Selected word">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-display text-3xl leading-snug break-all">{text}</span>
        <span className="text-muted text-xs">Selected · next to tap</span>
      </div>
      {row("start", start)}
      {row("end", end)}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={small} disabled={!timed} onClick={onPlay}>
          Play from here (Enter)
        </button>
        <button type="button" className={small} disabled={!timed} onClick={onClear}>
          Clear timing
        </button>
      </div>
    </section>
  );
}
