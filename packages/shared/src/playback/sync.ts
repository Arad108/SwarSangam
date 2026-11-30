/**
 * Keeps the stem audio on the timeline of a master clock (the video).
 *
 * Platform-neutral: the web player passes an HTMLVideoElement and a Web Audio
 * output; a native app would pass adapters around its own player and audio engine.
 */

export interface MasterClock {
  readonly currentTime: number;
  readonly paused: boolean;
  readonly ended: boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface StemOutput {
  /** Start sounding from this media time in seconds, replacing current playback. */
  start(mediaTime: number): void;
  stop(): void;
  /** The media time being heard now, or null when stopped. */
  position(): number | null;
}

export interface SyncOptions {
  /** Drift in seconds that triggers a resync during steady playback. */
  tolerance?: number;
  /** Error in seconds after a start that is corrected once the clock runs steadily. */
  alignTolerance?: number;
  /** Milliseconds between drift checks. */
  checkEvery?: number;
  /** Consecutive out-of-tolerance checks needed before resyncing. */
  strikes?: number;
  timers?: {
    setInterval: (callback: () => void, ms: number) => unknown;
    clearInterval: (handle: unknown) => void;
  };
}

export interface SyncStats {
  /** Audio position minus clock position at the last check, or null when stopped. */
  drift: number | null;
  /** Restarts because the audio drifted during steady playback. */
  resyncs: number;
  /** One-off corrections made shortly after playback started or jumped. */
  alignments: number;
}

/** The clock moves (again) from its current position. */
const RUNNING_EVENTS = ["playing", "seeked"];
/** The clock stops or jumps; audio must stop until it runs again. */
const HALTING_EVENTS = ["pause", "waiting", "seeking", "ended", "emptied", "abort", "error"];

/** Readings ignored right after a start, while the clock gets going. */
const SETTLE_SKIP = 1;
/** Readings whose median decides whether a start needs correcting. */
const SETTLE_SAMPLES = 3;

/**
 * A player's clock often takes a moment to get moving after play or a seek, by a
 * different amount each time. So the audio starts at once, the error is measured
 * once the clock runs steadily, and a start that is noticeably off is corrected
 * a single time. After that, only real drift triggers a restart.
 */
export class SyncController {
  readonly stats: SyncStats = { drift: null, resyncs: 0, alignments: 0 };
  private readonly tolerance: number;
  private readonly alignTolerance: number;
  private readonly checkEvery: number;
  private readonly strikesNeeded: number;
  private readonly timers: NonNullable<SyncOptions["timers"]>;
  private timer: unknown = null;
  private strikes = 0;
  private attached = false;
  /** Null once the current start has settled. */
  private settling: { skip: number; drifts: number[] } | null = null;

  constructor(
    private readonly clock: MasterClock,
    private readonly output: StemOutput,
    options: SyncOptions = {},
  ) {
    this.tolerance = options.tolerance ?? 0.06;
    this.alignTolerance = options.alignTolerance ?? 0.02;
    this.checkEvery = options.checkEvery ?? 250;
    this.strikesNeeded = options.strikes ?? 2;
    this.timers = options.timers ?? {
      setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
      clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
    };
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    for (const type of RUNNING_EVENTS) this.clock.addEventListener(type, this.onRunning);
    for (const type of HALTING_EVENTS) this.clock.addEventListener(type, this.onHalt);
    this.onRunning(); // in case the clock is already playing
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    for (const type of RUNNING_EVENTS) this.clock.removeEventListener(type, this.onRunning);
    for (const type of HALTING_EVENTS) this.clock.removeEventListener(type, this.onHalt);
    this.halt();
  }

  private readonly onRunning = () => {
    if (!this.clock.paused && !this.clock.ended) this.begin(true);
  };

  private readonly onHalt = () => this.halt();

  /** `settle`: the clock may still be getting going, so verify this start. */
  private begin(settle: boolean): void {
    this.output.start(this.clock.currentTime);
    this.strikes = 0;
    this.settling = settle ? { skip: SETTLE_SKIP, drifts: [] } : null;
    if (this.timer === null) {
      this.timer = this.timers.setInterval(this.check, this.checkEvery);
    }
  }

  private halt(): void {
    this.output.stop();
    if (this.timer !== null) {
      this.timers.clearInterval(this.timer);
      this.timer = null;
    }
    this.strikes = 0;
    this.settling = null;
    this.stats.drift = null;
  }

  private readonly check = () => {
    if (this.clock.paused || this.clock.ended) return;
    const heard = this.output.position();
    if (heard === null) return;
    const drift = heard - this.clock.currentTime;
    this.stats.drift = drift;

    if (this.settling) {
      if (this.settling.skip > 0) {
        this.settling.skip -= 1;
        return;
      }
      this.settling.drifts.push(drift);
      if (this.settling.drifts.length < SETTLE_SAMPLES) return;
      const error = median(this.settling.drifts);
      this.settling = null;
      if (Math.abs(error) > this.alignTolerance) {
        this.stats.alignments += 1;
        this.begin(false); // the clock now runs steadily, so this start is accurate
      }
      return;
    }

    if (Math.abs(drift) <= this.tolerance) {
      this.strikes = 0;
      return;
    }
    this.strikes += 1;
    if (this.strikes >= this.strikesNeeded) {
      this.stats.resyncs += 1;
      this.begin(false);
    }
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export interface StartPlan {
  /** Output-clock time at which the sources start. */
  when: number;
  /** Media time of the first sample played. */
  offset: number;
  /** Output latency assumed for this start, in seconds. */
  latency: number;
}

/**
 * Where to start the stems so that what is heard matches the clock.
 *
 * Sound started at `when` reaches the speaker `latency` seconds later, by which
 * time the clock has moved on by `lead + latency`, so the stems start that far ahead.
 */
export function planStart(now: number, mediaTime: number, latency: number, lead = 0.03): StartPlan {
  const safeLatency = Number.isFinite(latency) && latency > 0 ? latency : 0;
  return { when: now + lead, offset: mediaTime + lead + safeLatency, latency: safeLatency };
}

/** The media time reaching the speaker at output-clock time `now`. */
export function heardMediaTime(now: number, plan: StartPlan): number {
  return plan.offset + (now - plan.when) - plan.latency;
}
