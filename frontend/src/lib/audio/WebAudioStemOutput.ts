import {
  heardMediaTime,
  planStart,
  safeMasterGain,
  STEM_KINDS,
  type StartPlan,
  type StemGains,
  type StemKind,
  type StemOutput,
} from "@swarsangam/shared";

/** Fade applied whenever playback starts or stops, so seeks never click. */
const FADE_SECONDS = 0.015;
/** Time constant for slider changes: smooth, but effectively immediate. */
const GAIN_SMOOTHING = 0.02;

interface Voice {
  sources: AudioBufferSourceNode[];
  fades: GainNode[];
}

/**
 * Plays the vocals and instrumental stems through Web Audio.
 *
 * Both stems are decoded fully and started with the same call time, so they are
 * sample-locked to each other. Only the start position follows the video.
 */
export class WebAudioStemOutput implements StemOutput {
  readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly stemGains: Record<StemKind, GainNode>;
  private buffers: Record<StemKind, AudioBuffer> | null = null;
  private voice: Voice | null = null;
  private plan: StartPlan | null = null;

  constructor() {
    // The stems are 44.1 kHz; matching it avoids resampling them on decode.
    this.context = new AudioContext({ sampleRate: 44100, latencyHint: "interactive" });
    this.master = this.context.createGain();
    this.master.connect(this.context.destination);
    const gain = () => {
      const node = this.context.createGain();
      node.connect(this.master);
      return node;
    };
    this.stemGains = { vocals: gain(), instrumental: gain() };
  }

  get duration(): number {
    return this.buffers?.vocals.duration ?? 0;
  }

  get masterGain(): number {
    return this.master.gain.value;
  }

  /** Downloads and decodes both stems. `onProgress` receives 0 to 1. */
  async load(
    urls: Record<StemKind, string>,
    onProgress: (fraction: number) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const received: Record<StemKind, number> = { vocals: 0, instrumental: 0 };
    const totals: Record<StemKind, number> = { vocals: 0, instrumental: 0 };
    const report = () => {
      const total = totals.vocals + totals.instrumental;
      if (total > 0) onProgress(Math.min(1, (received.vocals + received.instrumental) / total));
    };

    const download = async (kind: StemKind): Promise<ArrayBuffer> => {
      const response = await fetch(urls[kind], { signal });
      if (!response.ok || !response.body) {
        throw new Error(`The ${kind} track could not be loaded (HTTP ${response.status}).`);
      }
      totals[kind] = Number(response.headers.get("content-length")) || 0;
      const parts: Uint8Array[] = [];
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        received[kind] += value.length;
        report();
      }
      const whole = new Uint8Array(received[kind]);
      let at = 0;
      for (const part of parts) {
        whole.set(part, at);
        at += part.length;
      }
      return whole.buffer;
    };

    const [vocalsData, instrumentalData] = await Promise.all([
      download("vocals"),
      download("instrumental"),
    ]);
    let vocals: AudioBuffer;
    let instrumental: AudioBuffer;
    try {
      [vocals, instrumental] = await Promise.all([
        this.context.decodeAudioData(vocalsData),
        this.context.decodeAudioData(instrumentalData),
      ]);
    } catch {
      throw new Error("The separated tracks could not be decoded by this browser.");
    }
    if (Math.abs(vocals.length - instrumental.length) > 1) {
      throw new Error("The vocals and instrumental tracks have different lengths. Separate again.");
    }
    this.buffers = { vocals, instrumental };
    this.master.gain.value = safeMasterGain(measurePeaks(vocals, instrumental));
  }

  /** Must be called from a user gesture before the first start. */
  resume(): Promise<void> {
    return this.context.state === "running" ? Promise.resolve() : this.context.resume();
  }

  start(mediaTime: number): void {
    if (!this.buffers) return;
    this.stop();
    if (this.context.state !== "running") void this.context.resume();
    const latency = this.context.outputLatency || this.context.baseLatency || 0;
    const plan = planStart(this.context.currentTime, Math.max(0, mediaTime), latency);
    if (plan.offset >= this.duration) return;

    const voice: Voice = { sources: [], fades: [] };
    for (const kind of STEM_KINDS) {
      const source = this.context.createBufferSource();
      source.buffer = this.buffers[kind];
      const fade = this.context.createGain();
      fade.gain.setValueAtTime(0, plan.when);
      fade.gain.linearRampToValueAtTime(1, plan.when + FADE_SECONDS);
      source.connect(fade).connect(this.stemGains[kind]);
      source.start(plan.when, plan.offset);
      voice.sources.push(source);
      voice.fades.push(fade);
    }
    this.voice = voice;
    this.plan = plan;
  }

  stop(): void {
    const voice = this.voice;
    this.voice = null;
    this.plan = null;
    if (!voice) return;
    const now = this.context.currentTime;
    for (const fade of voice.fades) {
      fade.gain.cancelScheduledValues(now);
      fade.gain.setValueAtTime(fade.gain.value, now);
      fade.gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
    }
    voice.sources.forEach((source, index) => {
      source.onended = () => {
        source.disconnect();
        voice.fades[index]?.disconnect();
      };
      try {
        source.stop(now + FADE_SECONDS + 0.005);
      } catch {
        // Already stopped.
      }
    });
  }

  position(): number | null {
    return this.plan ? heardMediaTime(this.context.currentTime, this.plan) : null;
  }

  setGains(gains: StemGains): void {
    const now = this.context.currentTime;
    for (const kind of STEM_KINDS) {
      this.stemGains[kind].gain.setTargetAtTime(gains[kind], now, GAIN_SMOOTHING);
    }
  }

  /** Current target gain of each stem, for diagnostics. */
  gains(): StemGains {
    return {
      vocals: this.stemGains.vocals.gain.value,
      instrumental: this.stemGains.instrumental.gain.value,
    };
  }

  close(): void {
    this.stop();
    void this.context.close();
  }
}

function measurePeaks(vocals: AudioBuffer, instrumental: AudioBuffer) {
  const peaks = { vocals: 0, instrumental: 0, sum: 0 };
  const channels = Math.min(vocals.numberOfChannels, instrumental.numberOfChannels);
  const length = Math.min(vocals.length, instrumental.length);
  for (let channel = 0; channel < channels; channel++) {
    const v = vocals.getChannelData(channel);
    const i = instrumental.getChannelData(channel);
    for (let n = 0; n < length; n++) {
      const a = Math.abs(v[n]!);
      const b = Math.abs(i[n]!);
      const s = Math.abs(v[n]! + i[n]!);
      if (a > peaks.vocals) peaks.vocals = a;
      if (b > peaks.instrumental) peaks.instrumental = b;
      if (s > peaks.sum) peaks.sum = s;
    }
  }
  return peaks;
}
