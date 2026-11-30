"use client";

import { DIM_LEVELS, modeOf, type MixerSettings } from "@swarsangam/shared";
import { useId } from "react";

import { ModeButtons } from "./ModeButtons";

interface Props {
  mixer: MixerSettings;
  onChange: (next: MixerSettings) => void;
  enabled: boolean;
  /** Shown instead of the controls' normal hint when the mixer is unavailable. */
  notice: string | null;
}

export function MixerPanel({ mixer, onChange, enabled, notice }: Props) {
  const dimId = useId();
  const mode = modeOf(mixer);

  return (
    <section aria-labelledby="mixer-heading" className="panel p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 id="mixer-heading" className="font-display text-2xl">
          Mixer
        </h2>
        <div className="flex flex-wrap items-center gap-4">
          <ModeButtons mixer={mixer} onChange={onChange} disabled={!enabled} />
          <label htmlFor={dimId} className="text-muted flex items-center gap-2 text-sm">
            Dim level
            <select
              id={dimId}
              value={mixer.dimLevel}
              disabled={!enabled}
              onChange={(event) => {
                const dimLevel = Number(event.target.value);
                onChange({ ...mixer, dimLevel, vocals: mode === "dim" ? dimLevel : mixer.vocals });
              }}
              className="border-line bg-ink text-cream rounded-lg border px-2 py-1 disabled:opacity-40"
            >
              {DIM_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {Math.round(level * 100)}%
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <Slider
          label="Original vocals"
          value={mixer.vocals}
          disabled={!enabled}
          onChange={(vocals) => onChange({ ...mixer, vocals })}
        />
        <Slider
          label="Instrumental"
          value={mixer.instrumental}
          disabled={!enabled}
          onChange={(instrumental) => onChange({ ...mixer, instrumental })}
        />
      </div>

      <p className={`mt-5 text-sm ${notice ? "text-saffron" : "text-muted"}`} role={notice ? "status" : undefined}>
        {notice ??
          (mode === null
            ? "Custom mix. Changes apply instantly and never affect timing."
            : "Changes apply instantly and never affect timing.")}
      </p>
    </section>
  );
}

function Slider({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const percent = Math.round(value * 100);
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <span className="text-muted text-sm tabular-nums">{percent}%</span>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        disabled={disabled}
        aria-valuetext={`${percent}%`}
        onChange={(event) => onChange(Number(event.target.value) / 100)}
        className="accent-saffron block w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
      />
    </div>
  );
}
