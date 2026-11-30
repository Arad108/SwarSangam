/** Mixer settings for the two separated stems. No platform dependencies. */

export type StemKind = "vocals" | "instrumental";
export const STEM_KINDS: readonly StemKind[] = ["vocals", "instrumental"];

export type MixMode = "original" | "dim" | "instrumental_only";

export interface MixerSettings {
  /** Slider positions from 0 to 1. */
  vocals: number;
  instrumental: number;
  /** Vocal slider position that the Dim Vocals mode uses. */
  dimLevel: number;
}

export type StemGains = Record<StemKind, number>;

export const DIM_LEVELS = [0.2, 0.3, 0.4, 0.5] as const;
export const DEFAULT_MIXER: MixerSettings = { vocals: 1, instrumental: 1, dimLevel: 0.4 };

export const clamp01 = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

export function withMode(settings: MixerSettings, mode: MixMode): MixerSettings {
  switch (mode) {
    case "original":
      return { ...settings, vocals: 1, instrumental: 1 };
    case "dim":
      return { ...settings, vocals: settings.dimLevel, instrumental: 1 };
    case "instrumental_only":
      return { ...settings, vocals: 0, instrumental: 1 };
  }
}

/** The mode the sliders currently match, or null for a custom mix. */
export function modeOf(settings: MixerSettings): MixMode | null {
  if (settings.instrumental !== 1) return null;
  if (settings.vocals === 1) return "original";
  if (settings.vocals === 0) return "instrumental_only";
  if (settings.vocals === settings.dimLevel) return "dim";
  return null;
}

/**
 * Slider position to amplitude. Squaring makes the slider feel even to the ear:
 * 50% is about -12 dB rather than -6 dB. 0 and 1 map to silence and unity.
 */
export const sliderToGain = (position: number) => clamp01(position) ** 2;

export function gainsOf(settings: MixerSettings): StemGains {
  return { vocals: sliderToGain(settings.vocals), instrumental: sliderToGain(settings.instrumental) };
}

/**
 * Overall gain that keeps every possible mix below full scale.
 *
 * For gains a, b in [0, 1], |a*v + b*i| is largest at a corner of that square, so
 * the loudest possible sample is the largest of |v|, |i| and |v + i|.
 */
export function safeMasterGain(peaks: { vocals: number; instrumental: number; sum: number }): number {
  const loudest = Math.max(peaks.vocals, peaks.instrumental, peaks.sum);
  return loudest > 0.999 ? 0.999 / loudest : 1;
}

/** Validates settings read back from storage. */
export function parseMixer(value: unknown): MixerSettings {
  if (typeof value !== "object" || value === null) return DEFAULT_MIXER;
  const record = value as Record<string, unknown>;
  const read = (key: keyof MixerSettings) => {
    const raw = record[key];
    return typeof raw === "number" && Number.isFinite(raw) ? clamp01(raw) : DEFAULT_MIXER[key];
  };
  const dimLevel = read("dimLevel");
  return {
    vocals: read("vocals"),
    instrumental: read("instrumental"),
    dimLevel: (DIM_LEVELS as readonly number[]).includes(dimLevel) ? dimLevel : DEFAULT_MIXER.dimLevel,
  };
}
