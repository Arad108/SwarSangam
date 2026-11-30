import { describe, expect, it } from "vitest";

import {
  DEFAULT_MIXER,
  gainsOf,
  heardMediaTime,
  modeOf,
  parseMixer,
  planStart,
  safeMasterGain,
  sliderToGain,
  SyncController,
  withMode,
  type MasterClock,
  type StemOutput,
} from "../src";

describe("mixer", () => {
  it("applies and recognises the three modes", () => {
    const base = { ...DEFAULT_MIXER, dimLevel: 0.3 };
    expect(withMode(base, "original")).toMatchObject({ vocals: 1, instrumental: 1 });
    expect(withMode(base, "dim")).toMatchObject({ vocals: 0.3, instrumental: 1 });
    expect(withMode(base, "instrumental_only")).toMatchObject({ vocals: 0, instrumental: 1 });
    for (const mode of ["original", "dim", "instrumental_only"] as const) {
      expect(modeOf(withMode(base, mode))).toBe(mode);
    }
    expect(modeOf({ ...base, vocals: 0.7 })).toBeNull();
    expect(modeOf({ ...base, instrumental: 0.5 })).toBeNull();
  });

  it("keeps the endpoints exact and the curve monotonic", () => {
    expect(sliderToGain(0)).toBe(0);
    expect(sliderToGain(1)).toBe(1);
    expect(sliderToGain(0.5)).toBeCloseTo(0.25);
    expect(sliderToGain(2)).toBe(1);
    expect(sliderToGain(Number.NaN)).toBe(0);
    expect(gainsOf({ vocals: 1, instrumental: 0, dimLevel: 0.4 })).toEqual({ vocals: 1, instrumental: 0 });
  });

  it("limits the master gain only when a mix could clip", () => {
    expect(safeMasterGain({ vocals: 0.6, instrumental: 0.8, sum: 0.95 })).toBe(1);
    const gain = safeMasterGain({ vocals: 0.7, instrumental: 0.9, sum: 1.2 });
    expect(gain * 1.2).toBeCloseTo(0.999);
  });

  it("validates stored settings", () => {
    expect(parseMixer(null)).toEqual(DEFAULT_MIXER);
    expect(parseMixer({ vocals: 0.2, instrumental: 3, dimLevel: 0.3 })).toEqual({
      vocals: 0.2,
      instrumental: 1,
      dimLevel: 0.3,
    });
    expect(parseMixer({ vocals: "loud", dimLevel: 0.33 })).toMatchObject({
      vocals: DEFAULT_MIXER.vocals,
      dimLevel: DEFAULT_MIXER.dimLevel,
    });
  });
});

describe("start planning", () => {
  it("compensates for scheduling lead and output latency", () => {
    const plan = planStart(10, 42, 0.05, 0.03);
    expect(plan.when).toBeCloseTo(10.03);
    expect(plan.offset).toBeCloseTo(42.08);
    // What reaches the speaker always equals the clock position.
    for (const elapsed of [0, 0.03, 1, 30]) {
      expect(heardMediaTime(10 + elapsed, plan)).toBeCloseTo(42 + elapsed);
    }
  });

  it("ignores impossible latency values", () => {
    expect(planStart(0, 1, Number.NaN).latency).toBe(0);
    expect(planStart(0, 1, -1).latency).toBe(0);
  });
});

class FakeClock implements MasterClock {
  currentTime = 0;
  paused = true;
  ended = false;
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  listenerCount() {
    return [...this.listeners.values()].reduce((total, set) => total + set.size, 0);
  }

  play() {
    this.paused = false;
    this.emit("play");
    this.emit("playing");
  }
  pause() {
    this.paused = true;
    this.emit("pause");
  }
  seek(time: number) {
    this.emit("seeking");
    this.currentTime = time;
    this.emit("seeked");
  }
}

class FakeOutput implements StemOutput {
  calls: string[] = [];
  heard: number | null = null;
  start(mediaTime: number) {
    this.calls.push(`start ${mediaTime}`);
    this.heard = mediaTime;
  }
  stop() {
    this.calls.push("stop");
    this.heard = null;
  }
  position() {
    return this.heard;
  }
}

function setup(options = {}) {
  const clock = new FakeClock();
  const output = new FakeOutput();
  let tick: (() => void) | null = null;
  const sync = new SyncController(clock, output, {
    tolerance: 0.05,
    strikes: 2,
    ...options,
    timers: {
      setInterval: (callback) => {
        tick = callback;
        return 1;
      },
      clearInterval: () => {
        tick = null;
      },
    },
  });
  sync.attach();
  output.calls = []; // attach() on a paused clock only stops
  return { clock, output, sync, tick: () => tick?.(), ticking: () => tick !== null };
}

describe("sync controller", () => {
  it("starts with the clock and stops when it pauses", () => {
    const { clock, output, ticking } = setup();
    clock.currentTime = 12.5;
    clock.play();
    expect(output.calls).toEqual(["start 12.5"]);
    expect(ticking()).toBe(true);

    clock.pause();
    expect(output.calls.at(-1)).toBe("stop");
    expect(ticking()).toBe(false);
  });

  it("follows a seek during playback", () => {
    const { clock, output } = setup();
    clock.play();
    clock.seek(90);
    expect(output.calls).toEqual(["start 0", "stop", "start 90"]);
  });

  it("does not start when seeking while paused, and resumes at the new place", () => {
    const { clock, output } = setup();
    clock.seek(30);
    expect(output.calls).toEqual(["stop"]);
    clock.play();
    expect(output.calls.at(-1)).toBe("start 30");
  });

  it("restarting from the end begins at zero", () => {
    const { clock, output } = setup();
    clock.currentTime = 200;
    clock.play();
    clock.paused = true;
    clock.ended = true;
    clock.emit("ended");
    expect(output.calls.at(-1)).toBe("stop");
    clock.ended = false;
    clock.seek(0);
    clock.play();
    expect(output.calls.at(-1)).toBe("start 0");
  });

  it("stops while the clock buffers and restarts where it resumes", () => {
    const { clock, output } = setup();
    clock.play();
    clock.emit("waiting");
    expect(output.calls.at(-1)).toBe("stop");
    clock.currentTime = 4.2;
    clock.emit("playing");
    expect(output.calls.at(-1)).toBe("start 4.2");
  });

  it("corrects a start that is off once the clock runs steadily", () => {
    const { clock, output, sync, tick } = setup();
    clock.currentTime = 20;
    clock.play();
    output.heard = 20.4; // first reading, while the clock starts: ignored
    tick();
    for (const heard of [20.045, 20.05, 20.04]) {
      output.heard = heard;
      tick();
    }
    expect(sync.stats.alignments).toBe(1);
    expect(output.calls).toEqual(["start 20", "start 20"]);

    // Only once: later readings within tolerance leave it alone.
    output.heard = 20.03;
    tick();
    tick();
    expect(output.calls).toHaveLength(2);
    expect(sync.stats.resyncs).toBe(0);
  });

  it("leaves an accurate start alone", () => {
    const { clock, output, sync, tick } = setup();
    clock.play();
    for (const heard of [0.3, 0.01, -0.012, 0.005]) {
      output.heard = heard;
      tick();
    }
    expect(sync.stats.alignments).toBe(0);
    expect(output.calls).toEqual(["start 0"]);
  });

  it("verifies every start again after a seek", () => {
    const { clock, output, sync, tick } = setup();
    clock.play();
    for (let i = 0; i < 4; i++) tick(); // settled, no error
    clock.seek(50);
    for (const heard of [50.2, 50.05, 50.05, 50.05]) {
      output.heard = heard;
      tick();
    }
    expect(sync.stats.alignments).toBe(1);
    expect(output.calls.at(-1)).toBe("start 50");
  });

  it("resyncs only after sustained drift in steady playback", () => {
    const { clock, output, sync, tick } = setup();
    clock.play();
    for (let i = 0; i < 4; i++) tick(); // settle
    clock.currentTime = 10;
    output.heard = 10.02;
    tick();
    expect(sync.stats.drift).toBeCloseTo(0.02);

    output.heard = 10.2; // one bad reading is ignored
    tick();
    output.heard = 10.01;
    tick();
    expect(sync.stats.resyncs).toBe(0);

    output.heard = 10.3;
    tick();
    tick();
    expect(sync.stats.resyncs).toBe(1);
    expect(output.calls.at(-1)).toBe("start 10");
  });

  it("detaches cleanly", () => {
    const { clock, output, sync, ticking } = setup();
    clock.play();
    sync.detach();
    expect(output.calls.at(-1)).toBe("stop");
    expect(clock.listenerCount()).toBe(0);
    expect(ticking()).toBe(false);
    clock.seek(5);
    expect(output.calls.at(-1)).toBe("stop");
  });

  it("joins a clock that is already playing", () => {
    const clock = new FakeClock();
    clock.paused = false;
    clock.currentTime = 7;
    const output = new FakeOutput();
    new SyncController(clock, output, {
      timers: { setInterval: () => 1, clearInterval: () => undefined },
    }).attach();
    expect(output.calls).toEqual(["start 7"]);
  });
});
