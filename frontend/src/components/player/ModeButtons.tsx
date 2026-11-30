import { modeOf, withMode, type MixerSettings, type MixMode } from "@swarsangam/shared";

export const MODES: { mode: MixMode; label: string; key: string }[] = [
  { mode: "original", label: "Original", key: "1" },
  { mode: "dim", label: "Dim vocals", key: "2" },
  { mode: "instrumental_only", label: "Instrumental", key: "3" },
];

interface Props {
  mixer: MixerSettings;
  onChange: (next: MixerSettings) => void;
  disabled?: boolean;
  compact?: boolean;
}

export function ModeButtons({ mixer, onChange, disabled = false, compact = false }: Props) {
  const current = modeOf(mixer);
  return (
    <div
      role="group"
      aria-label="Vocal mode"
      className="bg-ink/60 border-line inline-flex rounded-full border p-1"
    >
      {MODES.map(({ mode, label, key }) => {
        const active = current === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            title={`${label} (${key})`}
            onClick={() => onChange(withMode(mixer, mode))}
            className={`cursor-pointer rounded-full font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              compact ? "px-3 py-1 text-xs" : "px-3 py-1.5 text-sm sm:px-4"
            } ${active ? "bg-saffron text-ink" : "text-cream hover:bg-raised"}`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
