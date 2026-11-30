"use client";

import { formatDuration, type MixerSettings } from "@swarsangam/shared";
import { useRef, useState, type ReactNode } from "react";

import { CollapseIcon, ExpandIcon, PauseIcon, PlayIcon, RestartIcon } from "./icons";
import { ModeButtons } from "./ModeButtons";

interface Props {
  time: number;
  duration: number;
  paused: boolean;
  disabled: boolean;
  onToggle: () => void;
  onSeek: (seconds: number) => void;
  onRestart: () => void;
  mixer?: MixerSettings;
  onMixer?: (next: MixerSettings) => void;
  mixerEnabled?: boolean;
  fullscreen?: boolean;
  /** Without it, no full-screen button is shown. */
  onFullscreen?: () => void;
  /** Extra controls at the right end, such as a speed selector. */
  extra?: ReactNode;
}

const iconButton =
  "text-cream hover:bg-white/10 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40";

export function TransportBar(props: Props) {
  const { time, duration, paused, disabled, fullscreen } = props;
  const dragging = useRef(false);
  const [dragValue, setDragValue] = useState<number | null>(null);

  const commit = () => {
    dragging.current = false;
    if (dragValue !== null) {
      props.onSeek(dragValue);
      setDragValue(null);
    }
  };
  const shown = dragValue ?? time;

  return (
    <div className="bg-gradient-to-t from-black/90 via-black/70 to-black/40 px-4 pt-3 pb-4">
      <input
        type="range"
        aria-label="Seek"
        min={0}
        max={duration || 0}
        step={0.1}
        value={Math.min(shown, duration || 0)}
        disabled={disabled || !duration}
        onPointerDown={() => (dragging.current = true)}
        onPointerUp={commit}
        onPointerCancel={commit}
        onChange={(event) => {
          const value = Number(event.target.value);
          if (dragging.current) setDragValue(value);
          else props.onSeek(value); // keyboard
        }}
        className="accent-saffron mb-2 block h-1.5 w-full cursor-pointer disabled:cursor-not-allowed"
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          className={iconButton}
          onClick={props.onToggle}
          disabled={disabled}
          aria-label={paused ? "Play" : "Pause"}
        >
          {paused ? <PlayIcon /> : <PauseIcon />}
        </button>
        <button
          type="button"
          className={iconButton}
          onClick={props.onRestart}
          disabled={disabled}
          aria-label="Restart from the beginning"
        >
          <RestartIcon />
        </button>
        <span className="text-cream/90 text-sm tabular-nums" aria-label="Playback time">
          {formatDuration(shown)} <span className="text-muted">/ {formatDuration(duration)}</span>
        </span>
        <div className="ml-auto flex items-center gap-2">
          {props.extra}
          {props.mixerEnabled && props.mixer && props.onMixer && (
            <ModeButtons mixer={props.mixer} onChange={props.onMixer} compact />
          )}
          {props.onFullscreen && (
            <button
              type="button"
              className={iconButton}
              onClick={props.onFullscreen}
              aria-label={fullscreen ? "Exit full screen" : "Full screen"}
            >
              {fullscreen ? <CollapseIcon /> : <ExpandIcon />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
