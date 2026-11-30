/**
 * Plain text <-> lines of words, keeping the timing of words that survive an edit.
 *
 * Words are separated by whitespace, so any script works (Devanagari, Latin…).
 * A blank line starts a new stanza.
 */

import { LYRICS_LIMITS, type DraftLine, type DraftWord } from "../contracts";

export type IdMaker = () => string;

/** Short random ids. Unique enough within one song; the server checks anyway. */
export const randomId: IdMaker = () =>
  Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

/** A token made only of punctuation or symbols, such as । ॥ , ! — or ♪. */
const PUNCTUATION_ONLY = /^[\p{P}\p{S}]+$/u;

/** Splits one line of text into words. Lone punctuation joins the word before it. */
export function tokenize(line: string): string[] {
  const words: string[] = [];
  let pending = ""; // punctuation before the first word
  for (const token of line.normalize("NFC").split(/\s+/u)) {
    if (!token) continue;
    if (PUNCTUATION_ONLY.test(token)) {
      if (words.length) words[words.length - 1] += token;
      else pending += token;
      continue;
    }
    words.push(pending + token);
    pending = "";
  }
  if (pending) words.push(pending);
  return words;
}

export function linesToText(lines: readonly DraftLine[]): string {
  return lines
    .map((line, index) => (line.stanza_start && index > 0 ? "\n" : "") + line.words.map((w) => w.text).join(" "))
    .join("\n");
}

export interface TextApplied {
  lines: DraftLine[];
  /** Timed words that no longer exist in the new text. */
  lostTimings: number;
}

/**
 * Builds lines from text. Words that are unchanged, in the same order, keep their
 * id and timing, so correcting a typo or adding a line does not lose earlier work.
 */
export function applyText(
  text: string,
  previous: readonly DraftLine[] = [],
  newId: IdMaker = randomId,
): TextApplied {
  const parsed: { stanza: boolean; words: string[] }[] = [];
  let blank = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const words = tokenize(raw);
    if (!words.length) {
      blank = true;
      continue;
    }
    parsed.push({ stanza: blank && parsed.length > 0, words });
    blank = false;
  }

  const old = previous.flatMap((line) => line.words.map((word) => ({ word, lineId: line.id })));
  const fresh = parsed.flatMap((line) => line.words);
  const match = matchSequences(
    old.map((item) => wordKey(item.word.text)),
    fresh.map(wordKey),
  );

  const usedLineIds = new Set<string>();
  const kept = new Set<number>();
  let position = 0;
  const lines: DraftLine[] = parsed.map((line) => {
    let lineId: string | null = null;
    const words: DraftWord[] = line.words.map((text) => {
      const oldIndex = match[position++];
      if (oldIndex === undefined || oldIndex < 0) return { id: newId(), text, start: null, end: null };
      kept.add(oldIndex);
      const { word, lineId: oldLineId } = old[oldIndex]!;
      if (lineId === null && !usedLineIds.has(oldLineId)) lineId = oldLineId;
      return { id: word.id, text, start: word.start, end: word.end };
    });
    if (lineId === null) lineId = newId();
    usedLineIds.add(lineId);
    return { id: lineId, stanza_start: line.stanza, words };
  });

  const lostTimings = old.filter((item, index) => item.word.start !== null && !kept.has(index)).length;
  return { lines, lostTimings };
}

/** Words compare equal when they differ only in punctuation or letter case. */
function wordKey(text: string): string {
  return text.replace(/[\p{P}\p{S}]/gu, "").toLowerCase() || text;
}

/** Above this many comparisons, the changed middle is not matched word by word. */
const MAX_COMPARISONS = 4_000_000;

/**
 * For each item of `next`, the index of the equal item in `prev` it continues, or
 * -1. Uses the longest common subsequence after trimming the common prefix and
 * suffix (edits are usually local, so the middle is small).
 */
export function matchSequences(prev: readonly string[], next: readonly string[]): number[] {
  const result = new Array<number>(next.length).fill(-1);
  let head = 0;
  while (head < prev.length && head < next.length && prev[head] === next[head]) {
    result[head] = head;
    head++;
  }
  let tailPrev = prev.length;
  let tailNext = next.length;
  while (tailPrev > head && tailNext > head && prev[tailPrev - 1] === next[tailNext - 1]) {
    tailPrev--;
    tailNext--;
    result[tailNext] = tailPrev;
  }
  const a = prev.slice(head, tailPrev);
  const b = next.slice(head, tailNext);
  if (!a.length || !b.length || a.length * b.length > MAX_COMPARISONS) return result;

  // lengths[i][j]: LCS of a[i:] and b[j:], in one flat array.
  const width = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * width + j] =
        a[i] === b[j]
          ? lengths[(i + 1) * width + j + 1]! + 1
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      result[head + j] = head + i;
      i++;
      j++;
    } else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i++;
    else j++;
  }
  return result;
}

/** Problems the server would reject, worded for the person editing. */
export function textProblems(lines: readonly DraftLine[]): string[] {
  const problems: string[] = [];
  let words = 0;
  lines.forEach((line, index) => {
    words += line.words.length;
    if (line.words.length > LYRICS_LIMITS.lineWords) {
      problems.push(`Line ${index + 1} has more than ${LYRICS_LIMITS.lineWords} words. Split it.`);
    }
    for (const word of line.words) {
      if (word.text.length > LYRICS_LIMITS.wordChars) {
        problems.push(`Line ${index + 1} has a word longer than ${LYRICS_LIMITS.wordChars} characters.`);
      }
    }
  });
  if (lines.length > LYRICS_LIMITS.lines) problems.push(`More than ${LYRICS_LIMITS.lines} lines.`);
  if (words > LYRICS_LIMITS.words) problems.push(`More than ${LYRICS_LIMITS.words} words.`);
  return problems;
}
