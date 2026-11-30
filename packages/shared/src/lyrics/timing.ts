/**
 * Word timing: editing operations for the tap-to-time editor, and the lookup that
 * tells a player which word is being sung at a given media time.
 *
 * Every operation returns new lines and leaves its input untouched, so editors
 * can keep an undo history. Times are seconds on the original media's timeline.
 */

import type { DraftLine, DraftWord } from "../contracts";

/** The shortest a word can be. */
export const MIN_WORD = 0.05;
/** Provisional length of a tapped word until the next tap or an explicit end. */
export const WORD_HOLD = 0.6;
/** Provisional length of a line's last word, which singers often hold. */
export const LINE_END_HOLD = 1.2;
/** The longest a line's last word is stretched to meet the next line's first tap. */
export const LINE_END_MAX = 3;
/** How long a finished line stays in focus before the next one takes over. */
export const LINE_LINGER = 0.6;

/** Word ends and starts this close together are treated as touching. */
const TOUCHING = 0.0015;

const round3 = (value: number) => Math.round(value * 1000) / 1000;

interface Slot {
  line: number;
  index: number;
  word: DraftWord;
}

function copyLines(lines: readonly DraftLine[]): DraftLine[] {
  return lines.map((line) => ({ ...line, words: line.words.map((word) => ({ ...word })) }));
}

function slots(lines: DraftLine[]): Slot[] {
  return lines.flatMap((line, lineIndex) =>
    line.words.map((word, index) => ({ line: lineIndex, index, word })),
  );
}

const isTimed = (word: DraftWord): word is DraftWord & { start: number; end: number } =>
  word.start !== null && word.end !== null;

function previousTimed(all: Slot[], sequence: number): Slot | null {
  for (let i = sequence - 1; i >= 0; i--) if (isTimed(all[i]!.word)) return all[i]!;
  return null;
}

function nextTimed(all: Slot[], sequence: number): Slot | null {
  for (let i = sequence + 1; i < all.length; i++) if (isTimed(all[i]!.word)) return all[i]!;
  return null;
}

export function formatTime(seconds: number): string {
  const sign = seconds < 0 ? "-" : "";
  const value = Math.abs(seconds);
  const minutes = Math.floor(value / 60);
  return `${sign}${minutes}:${(value - minutes * 60).toFixed(2).padStart(5, "0")}`;
}

export type EditResult =
  | { ok: true; lines: DraftLine[]; /** Word whose end is provisional, if any. */ open: string | null; cleared: number }
  | { ok: false; reason: string };

/**
 * "This word starts now."
 *
 * `open` is the word whose end is still provisional (the previous tap). It is
 * ended at this tap when it is in the same line; a line's last word is ended
 * here too, but held for at most LINE_END_MAX seconds. Later words that were
 * timed before `time` contradict this tap and lose their timing (`cleared`).
 */
export function tapWord(
  lines: readonly DraftLine[],
  sequence: number,
  time: number,
  open: string | null,
  duration?: number,
): EditResult {
  const next = copyLines(lines);
  const all = slots(next);
  const target = all[sequence];
  if (!target) return { ok: false, reason: "There is no word to time here." };
  const at = round3(time);
  if (at < 0 || (duration !== undefined && at > duration - MIN_WORD)) {
    return { ok: false, reason: "That is past the end of the song." };
  }

  const before = previousTimed(all, sequence);
  if (before && before.word.start! > at - MIN_WORD) {
    return {
      ok: false,
      reason: `“${before.word.text}”, earlier in the lyrics, starts at ${formatTime(before.word.start!)}. Tap after that point, or clear its timing first.`,
    };
  }
  if (before) {
    if (before.word.id === open) {
      before.word.end =
        before.line === target.line ? at : Math.min(at, round3(before.word.start! + LINE_END_MAX));
    } else if (before.word.end! > at) {
      before.word.end = at;
    }
  }

  let cleared = 0;
  for (let i = sequence + 1; i < all.length; i++) {
    const word: DraftWord = all[i]!.word;
    if (word.start === null) continue;
    if (word.start >= at + MIN_WORD) break;
    word.start = null;
    word.end = null;
    cleared++;
  }

  const lastInLine = target.index === next[target.line]!.words.length - 1;
  let end = at + (lastInLine ? LINE_END_HOLD : WORD_HOLD);
  const after = nextTimed(all, sequence);
  if (after) end = Math.min(end, after.word.start!);
  if (duration !== undefined) end = Math.min(end, duration);
  target.word.start = at;
  target.word.end = round3(end);
  return { ok: true, lines: next, open: target.word.id, cleared };
}

/** "This word ends now." */
export function endWord(
  lines: readonly DraftLine[],
  sequence: number,
  time: number,
): EditResult {
  const next = copyLines(lines);
  const all = slots(next);
  const target = all[sequence];
  if (!target || !isTimed(target.word)) return { ok: false, reason: "That word has no start yet." };
  const at = round3(time);
  if (at < target.word.start + MIN_WORD) {
    return { ok: false, reason: `“${target.word.text}” started at ${formatTime(target.word.start)}; end it later.` };
  }
  const after = nextTimed(all, sequence);
  if (after && after.word.start! < at) {
    return { ok: false, reason: `“${after.word.text}” already starts at ${formatTime(after.word.start!)}.` };
  }
  target.word.end = at;
  return { ok: true, lines: next, open: null, cleared: 0 };
}

export type Edge = "start" | "end" | "both";

/**
 * Moves a word's start, end or both by `delta` seconds, within its neighbours.
 * A neighbour that touches the moved edge moves with it, so contiguous words
 * stay contiguous.
 */
export function nudgeWord(
  lines: readonly DraftLine[],
  sequence: number,
  edge: Edge,
  delta: number,
  duration?: number,
): DraftLine[] {
  const next = copyLines(lines);
  const all = slots(next);
  const word = all[sequence]?.word;
  if (!word || !isTimed(word) || delta === 0) return next;
  const before = previousTimed(all, sequence)?.word;
  const after = nextTimed(all, sequence)?.word;

  const moveStart = (value: number) => {
    const touching = before && Math.abs(before.end! - word.start!) < TOUCHING;
    const low = before ? (touching ? before.start! + MIN_WORD : before.end!) : 0;
    const start = round3(Math.min(Math.max(value, low), word.end! - MIN_WORD));
    if (touching) before.end = start;
    word.start = start;
  };
  const moveEnd = (value: number) => {
    const touching = after && Math.abs(after.start! - word.end!) < TOUCHING;
    const high = after ? (touching ? after.end! - MIN_WORD : after.start!) : (duration ?? Infinity);
    const end = round3(Math.max(Math.min(value, high), word.start! + MIN_WORD));
    if (touching) after.start = end;
    word.end = end;
  };

  if (edge === "start") moveStart(word.start + delta);
  else if (edge === "end") moveEnd(word.end + delta);
  else if (delta > 0) {
    moveEnd(word.end + delta);
    moveStart(word.start + delta);
  } else {
    moveStart(word.start + delta);
    moveEnd(word.end + delta);
  }
  return next;
}

/** Sets one edge to an absolute time, within the same limits as nudging. */
export function setWordEdge(
  lines: readonly DraftLine[],
  sequence: number,
  edge: "start" | "end",
  time: number,
  duration?: number,
): DraftLine[] {
  const word = slots(copyLines(lines))[sequence]?.word;
  if (!word || !isTimed(word)) return copyLines(lines);
  return nudgeWord(lines, sequence, edge, time - word[edge], duration);
}

export function clearWord(lines: readonly DraftLine[], sequence: number): DraftLine[] {
  const next = copyLines(lines);
  const word = slots(next)[sequence]?.word;
  if (word) {
    word.start = null;
    word.end = null;
  }
  return next;
}

export function clearAllTimings(lines: readonly DraftLine[]): DraftLine[] {
  return lines.map((line) => ({
    ...line,
    words: line.words.map((word) => ({ ...word, start: null, end: null })),
  }));
}

/**
 * Moves every timing by `delta` seconds, for a song timed consistently early or
 * late. The move is limited so nothing goes before 0 or past `duration`.
 */
export function shiftAllTimings(
  lines: readonly DraftLine[],
  delta: number,
  duration?: number,
): { lines: DraftLine[]; applied: number } {
  const timed = lines.flatMap((line) => line.words).filter(isTimed);
  if (!timed.length) return { lines: copyLines(lines), applied: 0 };
  const first = Math.min(...timed.map((word) => word.start));
  const last = Math.max(...timed.map((word) => word.end));
  const latest = duration === undefined ? Infinity : duration - last;
  const applied = round3(Math.min(Math.max(delta, -first), latest));
  return {
    applied,
    lines: lines.map((line) => ({
      ...line,
      words: line.words.map((word) =>
        isTimed(word) ? { ...word, start: round3(word.start + applied), end: round3(word.end + applied) } : { ...word },
      ),
    })),
  };
}

/** Problems the server would reject. */
export function timingProblems(lines: readonly DraftLine[], duration?: number): string[] {
  const problems: string[] = [];
  let previous: DraftWord | null = null;
  lines.forEach((line, lineIndex) => {
    for (const word of line.words) {
      if ((word.start === null) !== (word.end === null)) {
        problems.push(`“${word.text}” (line ${lineIndex + 1}) has only half a timing.`);
        continue;
      }
      if (!isTimed(word)) continue;
      if (word.end <= word.start) problems.push(`“${word.text}” (line ${lineIndex + 1}) ends before it starts.`);
      if (previous && word.start < previous.end! - 0.0005) {
        problems.push(`“${word.text}” (line ${lineIndex + 1}) starts before “${previous.text}” ends.`);
      }
      if (duration !== undefined && word.end > duration + 0.25) {
        problems.push(`“${word.text}” (line ${lineIndex + 1}) ends after the song.`);
      }
      previous = word;
    }
  });
  return problems;
}

// ---------------------------------------------------------------------------
// Playback lookup

export interface TimelineWord {
  sequence: number;
  line: number;
  start: number;
  end: number;
}

export interface TimelineLine {
  /** Index into the lines the timeline was built from. */
  line: number;
  start: number;
  end: number;
}

export interface Timeline {
  /** Timed words, in order (they never overlap, so also sorted by start). */
  words: TimelineWord[];
  /** Lines with at least one timed word, in order. */
  lines: TimelineLine[];
  /** For each line index, its position in `lines`, or -1 when untimed. */
  lineSlot: number[];
  /** Sequence number of each line's first word. */
  firstSequence: number[];
}

export function buildTimeline(lines: readonly DraftLine[]): Timeline {
  const words: TimelineWord[] = [];
  const timedLines: TimelineLine[] = [];
  const lineSlot: number[] = [];
  const firstSequence: number[] = [];
  let sequence = 0;
  lines.forEach((line, lineIndex) => {
    firstSequence.push(sequence);
    let start = Infinity;
    let end = -Infinity;
    for (const word of line.words) {
      if (isTimed(word)) {
        words.push({ sequence, line: lineIndex, start: word.start, end: word.end });
        start = Math.min(start, word.start);
        end = Math.max(end, word.end);
      }
      sequence++;
    }
    lineSlot.push(Number.isFinite(start) ? timedLines.length : -1);
    if (Number.isFinite(start)) timedLines.push({ line: lineIndex, start, end });
  });
  return { words, lines: timedLines, lineSlot, firstSequence };
}

export interface LyricsPosition {
  /** Line to show prominently (index into the lines), or null without timings. */
  line: number | null;
  /** The timed line after it, or null. */
  next: number | null;
  /** Sequence number of the word being sung, or null between words. */
  word: number | null;
  /** How far through that word, 0 to 1. */
  progress: number;
  /** Sequence number of the last word that has started; -1 before the first. */
  reached: number;
  /** Seconds until the focus line starts, when it has not started yet. */
  waiting: number | null;
}

const NOTHING: LyricsPosition = { line: null, next: null, word: null, progress: 0, reached: -1, waiting: null };

/** What to show at media time `time`. Runs in O(log n), so it can run every frame. */
export function locate(timeline: Timeline, time: number): LyricsPosition {
  const { words, lines, lineSlot } = timeline;
  if (!words.length) return NOTHING;

  // Last word whose start is at or before `time`.
  let low = 0;
  let high = words.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (words[middle]!.start <= time) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }

  const after = (slot: number) => (slot + 1 < lines.length ? lines[slot + 1]!.line : null);
  if (found < 0) {
    const first = lines[0]!;
    return { ...NOTHING, line: first.line, next: after(0), waiting: first.start - time };
  }

  const current = words[found]!;
  const singing = time < current.end;
  let slot = lineSlot[current.line]!;
  let waiting: number | null = null;
  const nextLine = lines[slot + 1];
  if (!singing && nextLine && time >= lines[slot]!.end + LINE_LINGER) {
    slot += 1;
    waiting = nextLine.start - time;
  }
  return {
    line: lines[slot]!.line,
    next: after(slot),
    word: singing ? current.sequence : null,
    progress: singing ? (time - current.start) / (current.end - current.start) : 0,
    reached: current.sequence,
    waiting,
  };
}
