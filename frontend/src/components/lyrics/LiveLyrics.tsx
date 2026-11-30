"use client";

import { buildTimeline, locate, type DraftLine, type LyricsPosition } from "@swarsangam/shared";
import { useEffect, useMemo, useRef, useState } from "react";

interface Props {
  lines: readonly DraftLine[];
  /** Current media time in seconds, read on every animation frame. */
  getTime: () => number;
  /** Larger type for full screen. */
  large?: boolean;
}

/** Countdown dots are shown in the last few seconds before a line starts. */
const COUNTDOWN_SECONDS = 3;

/**
 * Highlights the word being sung. The position is computed from the media clock
 * every frame; React re-renders only when the line or word changes, and the fill
 * inside the active word is set directly as a CSS variable.
 */
export function LiveLyrics({ lines, getTime, large = false }: Props) {
  const timeline = useMemo(() => buildTimeline(lines), [lines]);
  const [position, setPosition] = useState<LyricsPosition>(() => locate(timeline, 0));
  const [countdown, setCountdown] = useState(0);
  const activeRef = useRef<HTMLSpanElement>(null);
  const getTimeRef = useRef(getTime);
  getTimeRef.current = getTime;

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const next = locate(timeline, getTimeRef.current());
      setPosition((previous) =>
        previous.line === next.line &&
        previous.next === next.next &&
        previous.word === next.word &&
        previous.reached === next.reached
          ? previous
          : next,
      );
      const dots =
        next.waiting !== null && next.waiting > 0 && next.waiting <= COUNTDOWN_SECONDS
          ? Math.ceil(next.waiting)
          : 0;
      setCountdown(dots);
      activeRef.current?.style.setProperty("--fill", `${(next.progress * 100).toFixed(1)}%`);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [timeline]);

  if (position.line === null) return null;
  const focus = lines[position.line]!;
  const following = position.next === null ? null : lines[position.next]!;
  const firstSequence = timeline.firstSequence[position.line]!;

  return (
    <div
      className={`flex flex-col items-center gap-2 px-4 text-center ${large ? "py-8" : "py-5"}`}
      aria-live="off"
    >
      <div className="text-saffron h-4 text-sm tracking-[0.5em]" aria-hidden="true">
        {countdown > 0 ? "●".repeat(countdown) : ""}
      </div>
      <p
        className={`font-display leading-snug break-words ${large ? "text-5xl md:text-6xl" : "text-3xl md:text-4xl"}`}
      >
        {focus.words.map((word, index) => {
          const sequence = firstSequence + index;
          const active = sequence === position.word;
          const sung = !active && sequence <= position.reached;
          return (
            <span key={word.id}>
              {index > 0 && " "}
              <span
                ref={active ? activeRef : undefined}
                className={active ? "lyric-active" : sung ? "text-saffron" : "text-cream/85"}
              >
                {word.text}
              </span>
            </span>
          );
        })}
      </p>
      <p
        className={`text-muted font-display leading-snug break-words ${large ? "text-3xl" : "text-xl"}`}
      >
        {following ? following.words.map((word) => word.text).join(" ") : " "}
      </p>
    </div>
  );
}
