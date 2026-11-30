import { describe, expect, it } from "vitest";

import {
  applyText,
  buildTimeline,
  clearAllTimings,
  endWord,
  LINE_END_HOLD,
  LINE_END_MAX,
  linesToText,
  locate,
  matchSequences,
  nudgeWord,
  shiftAllTimings,
  tapWord,
  textProblems,
  timingProblems,
  tokenize,
  WORD_HOLD,
  type DraftLine,
} from "../src";

function ids() {
  let n = 0;
  return () => `id${++n}`;
}

/** Lines from text, then timings as [start, end] per word (null = untimed). */
function make(text: string, timings: ([number, number] | null)[] = []): DraftLine[] {
  const { lines } = applyText(text, [], ids());
  let i = 0;
  return lines.map((line) => ({
    ...line,
    words: line.words.map((word) => {
      const timing = timings[i++] ?? null;
      return { ...word, start: timing?.[0] ?? null, end: timing?.[1] ?? null };
    }),
  }));
}

const flat = (lines: DraftLine[]) => lines.flatMap((line) => line.words);
const times = (lines: DraftLine[]) => flat(lines).map((w) => (w.start === null ? null : [w.start, w.end]));

describe("tokenize", () => {
  it("splits on any whitespace and keeps Devanagari intact", () => {
    expect(tokenize("  जय  जय\tजिसकी जयकार ")).toEqual(["जय", "जय", "जिसकी", "जयकार"]);
    // Conjuncts with virama and zero-width joiner stay one word.
    expect(tokenize("क्‍ष त्र")).toEqual(["क्‍ष", "त्र"]);
  });

  it("attaches lone punctuation to the word before", () => {
    expect(tokenize("राणा प्रताप ।")).toEqual(["राणा", "प्रताप।"]);
    expect(tokenize("गाओ ॥ २ ॥")).toEqual(["गाओ॥", "२॥"]);
    expect(tokenize("— hello , world !")).toEqual(["—hello,", "world!"]);
    expect(tokenize("♪")).toEqual(["♪"]);
  });

  it("normalises to NFC", () => {
    expect(tokenize("é")).toEqual(["é"]);
  });
});

describe("text and lines", () => {
  it("turns blank lines into stanza breaks and back", () => {
    const text = "जय जय\nजिसकी जयकार\n\n\nमहाराणा प्रताप";
    const { lines } = applyText(text, [], ids());
    expect(lines.map((l) => l.stanza_start)).toEqual([false, false, true]);
    expect(lines.map((l) => l.words.length)).toEqual([2, 2, 2]);
    expect(linesToText(lines)).toBe("जय जय\nजिसकी जयकार\n\nमहाराणा प्रताप");
    // Leading blank lines do not mark the first line.
    expect(applyText("\n\nएक", [], ids()).lines[0]!.stanza_start).toBe(false);
  });

  it("keeps ids and timings of unchanged words when the text is edited", () => {
    const before = make("one two three\nfour five", [[1, 2], [2, 3], [3, 4], [5, 6], [6, 7]]);
    const { lines, lostTimings } = applyText("one TWO, three extra\n\nfour fixed five", before, ids());
    const words = flat(lines);
    expect(words.map((w) => w.text)).toEqual(["one", "TWO,", "three", "extra", "four", "fixed", "five"]);
    // Punctuation and case changes keep the timing.
    expect(times(lines)).toEqual([[1, 2], [2, 3], [3, 4], null, [5, 6], null, [6, 7]]);
    expect(words[0]!.id).toBe(flat(before)[0]!.id);
    expect(lines[0]!.id).toBe(before[0]!.id);
    expect(lines[1]!.id).toBe(before[1]!.id);
    expect(lines[1]!.stanza_start).toBe(true);
    expect(lostTimings).toBe(0);
  });

  it("counts timings lost to deleted or rewritten words", () => {
    const before = make("a b c d", [[1, 2], [2, 3], null, [4, 5]]);
    const result = applyText("a x c", before, ids());
    expect(times(result.lines)).toEqual([[1, 2], null, null]);
    expect(result.lostTimings).toBe(2);
  });

  it("never reuses one line id for two lines", () => {
    const before = make("a b c d");
    const { lines } = applyText("a b\nc d", before, ids());
    expect(new Set(lines.map((l) => l.id)).size).toBe(2);
  });

  it("matches the longest common subsequence in order", () => {
    // Either b or c can be kept, not both: the order changed.
    const swapped = matchSequences(["a", "b", "c", "d"], ["a", "c", "b", "d"]);
    expect([swapped[0], swapped[3]]).toEqual([0, 3]);
    expect(swapped.filter((index) => index >= 0)).toHaveLength(3);
    expect(matchSequences([], ["a"])).toEqual([-1]);
    expect(matchSequences(["x", "a", "y"], ["a", "a"])).toEqual([1, -1]);
  });

  it("is fast on a long song with an edit in the middle", () => {
    const words = Array.from({ length: 3000 }, (_, i) => `w${i % 50}`);
    const before = make(words.join(" "));
    const edited = [...words];
    edited.splice(1500, 1, "changed");
    const started = performance.now();
    const { lines } = applyText(edited.join(" "), before, ids());
    expect(performance.now() - started).toBeLessThan(500);
    expect(flat(lines)[1499]!.id).toBe(flat(before)[1499]!.id);
    expect(flat(lines)[1501]!.id).toBe(flat(before)[1501]!.id);
  });

  it("reports text the server would reject", () => {
    expect(textProblems(make("ok fine"))).toEqual([]);
    expect(textProblems(make("x".repeat(101)))).toHaveLength(1);
    expect(textProblems(make(Array(101).fill("w").join(" ")))).toHaveLength(1);
  });
});

describe("tap timing", () => {
  it("chains taps through a line and holds the line's last word", () => {
    let lines = make("a b c\nd e");
    let open: string | null = null;
    const taps: [number, number][] = [[0, 1], [1, 1.5], [2, 2.2], [3, 6.5]];
    for (const [sequence, time] of taps) {
      const result = tapWord(lines, sequence, time, open);
      if (!result.ok) throw new Error(result.reason);
      ({ lines, open } = result);
    }
    expect(times(lines)).toEqual([
      [1, 1.5],
      [1.5, 2.2],
      // Last word of the line: held, at most LINE_END_MAX, not stretched to 6.5.
      [2.2, 2.2 + LINE_END_MAX],
      [6.5, 6.5 + WORD_HOLD],
      null,
    ]);
    expect(timingProblems(lines)).toEqual([]);
  });

  it("gives a line's last word a provisional hold", () => {
    const result = tapWord(make("a\nb"), 0, 10, null);
    expect(result.ok && times(result.lines)[0]).toEqual([10, 10 + LINE_END_HOLD]);
  });

  it("does not stretch a word that was ended explicitly", () => {
    let lines = make("a b");
    let result = tapWord(lines, 0, 1, null);
    if (!result.ok) throw new Error();
    result = endWord(result.lines, 0, 1.3);
    if (!result.ok) throw new Error();
    result = tapWord(result.lines, 1, 2, result.open);
    if (!result.ok) throw new Error();
    lines = result.lines;
    expect(times(lines)).toEqual([[1, 1.3], [2, 2 + LINE_END_HOLD]]);
  });

  it("refuses a tap before an earlier word", () => {
    const lines = make("a b", [[5, 6], null]);
    const result = tapWord(lines, 1, 4, null);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain("“a”");
  });

  it("clears later timings that a re-tap contradicts", () => {
    const lines = make("a b c d", [[1, 2], [2, 3], [3, 4], [9, 10]]);
    const result = tapWord(lines, 1, 3.5, null);
    if (!result.ok) throw new Error();
    // c started at 3, before the new tap, so it is cleared; d (9) stays.
    expect(times(result.lines)).toEqual([[1, 2], [3.5, 3.5 + WORD_HOLD], null, [9, 10]]);
    expect(result.cleared).toBe(1);
  });

  it("keeps a provisional end clear of the next timed word", () => {
    const lines = make("a b c", [null, null, [5, 6]]);
    const result = tapWord(lines, 1, 4.8, null);
    expect(result.ok && times(result.lines)[1]).toEqual([4.8, 5]);
  });

  it("does not time past the end of the song", () => {
    expect(tapWord(make("a"), 0, 99.99, null, 100).ok).toBe(false);
    const result = tapWord(make("a"), 0, 99.5, null, 100);
    expect(result.ok && times(result.lines)[0]).toEqual([99.5, 100]);
  });

  it("checks ends", () => {
    const lines = make("a b", [[1, 2], [3, 4]]);
    expect(endWord(lines, 0, 1.01).ok).toBe(false); // shorter than MIN_WORD
    expect(endWord(lines, 0, 3.5).ok).toBe(false); // b already started
    expect(endWord(make("a b"), 0, 1).ok).toBe(false); // not started
  });

  it("does not change its input", () => {
    const lines = make("a b");
    const snapshot = JSON.stringify(lines);
    tapWord(lines, 0, 1, null);
    nudgeWord(lines, 0, "start", 1);
    shiftAllTimings(lines, 1);
    expect(JSON.stringify(lines)).toBe(snapshot);
  });
});

describe("adjusting timings", () => {
  it("moves touching neighbours together and respects gaps", () => {
    const lines = make("a b c", [[1, 2], [2, 3], [3.5, 4]]);
    // b's start touches a's end, so a's end follows.
    expect(times(nudgeWord(lines, 1, "start", -0.25))).toEqual([[1, 1.75], [1.75, 3], [3.5, 4]]);
    // b's end has a gap after it: limited by c's start.
    expect(times(nudgeWord(lines, 1, "end", 2))).toEqual([[1, 2], [2, 3.5], [3.5, 4]]);
    // A word never becomes shorter than MIN_WORD, nor pushes a neighbour below it.
    expect(times(nudgeWord(lines, 1, "start", -5))[0]).toEqual([1, 1.05]);
    expect(times(nudgeWord(lines, 1, "start", 5))[1]).toEqual([2.95, 3]);
  });

  it("shifts a whole word", () => {
    const lines = make("a b", [[1, 2], [3, 4]]);
    expect(times(nudgeWord(lines, 1, "both", -0.5))).toEqual([[1, 2], [2.5, 3.5]]);
    expect(times(nudgeWord(lines, 1, "both", 0.5, 4.2))[1]).toEqual([3.5, 4.2]);
  });

  it("shifts everything within the song", () => {
    const lines = make("a b c", [[1, 2], null, [3, 4]]);
    expect(times(shiftAllTimings(lines, 0.25).lines)).toEqual([[1.25, 2.25], null, [3.25, 4.25]]);
    const early = shiftAllTimings(lines, -5);
    expect(early.applied).toBe(-1);
    expect(times(early.lines)[0]).toEqual([0, 1]);
    expect(shiftAllTimings(lines, 5, 4.5).applied).toBe(0.5);
    expect(times(clearAllTimings(lines))).toEqual([null, null, null]);
  });

  it("reports overlaps and half timings", () => {
    const bad = make("a b c", [[1, 2], [1.5, 3], null]);
    bad[0]!.words[2]!.start = 7;
    expect(timingProblems(bad)).toHaveLength(2);
    expect(timingProblems(make("a", [[1, 9]]), 5)).toHaveLength(1);
  });
});

describe("locate", () => {
  // Line 0: a b (1–2, 2–3). Line 1 untimed. Line 2: d e (10–11, 11.5–12).
  const lines = make("a b\nc\nd e", [[1, 2], [2, 3], null, [10, 11], [11.5, 12]]);
  const timeline = buildTimeline(lines);

  it("shows the first line before singing starts", () => {
    expect(locate(timeline, 0.25)).toEqual({ line: 0, next: 2, word: null, progress: 0, reached: -1, waiting: 0.75 });
  });

  it("follows the word being sung", () => {
    const position = locate(timeline, 2.5);
    expect(position).toMatchObject({ line: 0, next: 2, word: 1, reached: 1, waiting: null });
    expect(position.progress).toBeCloseTo(0.5);
    expect(locate(timeline, 1)).toMatchObject({ word: 0, progress: 0 });
  });

  it("keeps a finished line briefly, then shows the next one with a countdown", () => {
    expect(locate(timeline, 3.2)).toMatchObject({ line: 0, word: null, reached: 1 });
    const later = locate(timeline, 5);
    expect(later).toMatchObject({ line: 2, next: null, word: null, reached: 1 });
    expect(later.waiting).toBeCloseTo(5);
  });

  it("is between words in a gap inside a line", () => {
    expect(locate(timeline, 11.2)).toMatchObject({ line: 2, word: null, reached: 3, waiting: null });
  });

  it("stays on the last line after the song", () => {
    expect(locate(timeline, 100)).toMatchObject({ line: 2, next: null, word: null, reached: 4 });
  });

  it("handles lyrics without timings", () => {
    expect(locate(buildTimeline(make("a b")), 5).line).toBeNull();
    expect(buildTimeline(lines).lineSlot).toEqual([0, -1, 1]);
    expect(buildTimeline(lines).firstSequence).toEqual([0, 2, 3]);
  });
});
