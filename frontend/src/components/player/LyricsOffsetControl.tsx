"use client";

import { LYRICS_OFFSET_MAX } from "@/lib/lyrics/useLyricsOffset";

const STEP = 0.05;

/** Moves the highlighting to match speakers that delay the sound. */
export function LyricsOffsetControl({ offset, onChange }: { offset: number; onChange: (value: number) => void }) {
  const milliseconds = Math.round(offset * 1000);
  const button = "btn btn-ghost px-3 py-1.5 text-sm";
  return (
    <section aria-label="Lyrics timing" className="panel flex flex-wrap items-center gap-3 p-4 text-sm">
      <span className="font-medium">Lyrics timing</span>
      <button
        type="button"
        className={button}
        onClick={() => onChange(offset - STEP)}
        disabled={offset <= -LYRICS_OFFSET_MAX}
      >
        Earlier
      </button>
      <span className="w-20 text-center tabular-nums" aria-live="polite">
        {milliseconds === 0 ? "In sync" : `${milliseconds > 0 ? "+" : "−"}${Math.abs(milliseconds)} ms`}
      </span>
      <button
        type="button"
        className={button}
        onClick={() => onChange(offset + STEP)}
        disabled={offset >= LYRICS_OFFSET_MAX}
      >
        Later
      </button>
      {milliseconds !== 0 && (
        <button type="button" className="text-muted hover:text-cream underline" onClick={() => onChange(0)}>
          Reset
        </button>
      )}
      <span className="text-muted basis-full text-xs">
        If the words light up before you hear them (common with Bluetooth speakers), move them later. This
        applies to every song in this browser.
      </span>
    </section>
  );
}
