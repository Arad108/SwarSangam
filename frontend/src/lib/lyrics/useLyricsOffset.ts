"use client";

import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "swarsangam.lyricsOffset";
/** Limit, in seconds. Enough for Bluetooth speakers, which can lag 100–300 ms. */
export const LYRICS_OFFSET_MAX = 1;

/**
 * Moves the highlighting later (positive) or earlier (negative), in seconds, for
 * speakers that delay the sound. Remembered in this browser, for all songs.
 */
export function useLyricsOffset() {
  const [offset, setOffsetState] = useState(0);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(STORAGE_KEY));
      if (Number.isFinite(saved) && Math.abs(saved) <= LYRICS_OFFSET_MAX) setOffsetState(saved);
    } catch {
      // Storage unavailable: start at 0.
    }
  }, []);

  const setOffset = useCallback((value: number) => {
    const next = Math.round(Math.min(Math.max(value, -LYRICS_OFFSET_MAX), LYRICS_OFFSET_MAX) * 1000) / 1000;
    setOffsetState(next);
    try {
      localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // Applied but not remembered.
    }
  }, []);

  return [offset, setOffset] as const;
}
