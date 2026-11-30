"use client";

import { useEffect, useState, type RefObject } from "react";

export interface MediaState {
  time: number;
  duration: number;
  paused: boolean;
  /** Playing was requested but the media is waiting for data. */
  buffering: boolean;
}

const INITIAL: MediaState = { time: 0, duration: 0, paused: true, buffering: false };
/** Display precision for the clock; finer changes do not re-render. */
const TIME_STEP = 0.1;

/** Reads the element's real playback position on every frame while it plays. */
export function useMediaState(ref: RefObject<HTMLMediaElement | null>): MediaState {
  const [state, setState] = useState(INITIAL);

  useEffect(() => {
    const media = ref.current;
    if (!media) return;
    let frame = 0;

    const read = () => {
      const next: MediaState = {
        time: media.currentTime,
        duration: Number.isFinite(media.duration) ? media.duration : 0,
        paused: media.paused || media.ended,
        buffering: !media.paused && media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA,
      };
      setState((previous) =>
        Math.abs(previous.time - next.time) < TIME_STEP &&
        previous.duration === next.duration &&
        previous.paused === next.paused &&
        previous.buffering === next.buffering
          ? previous
          : next,
      );
    };
    const loop = () => {
      read();
      frame = requestAnimationFrame(loop);
    };
    const onPlay = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(loop);
    };
    const onStop = () => {
      cancelAnimationFrame(frame);
      read();
    };

    const updates = ["timeupdate", "durationchange", "loadedmetadata", "seeking", "seeked", "waiting", "playing"];
    media.addEventListener("play", onPlay);
    media.addEventListener("pause", onStop);
    media.addEventListener("ended", onStop);
    for (const type of updates) media.addEventListener(type, read);
    read();
    if (!media.paused) onPlay();

    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("play", onPlay);
      media.removeEventListener("pause", onStop);
      media.removeEventListener("ended", onStop);
      for (const type of updates) media.removeEventListener(type, read);
    };
  }, [ref]);

  return state;
}
