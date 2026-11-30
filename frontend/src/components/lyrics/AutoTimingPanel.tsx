"use client";

import type { AlignmentStatus } from "@swarsangam/shared";

const STAGES: Record<string, string> = {
  loading: "Loading the model",
  listening: "Listening to the vocals",
  aligning: "Lining up the words",
  saving: "Saving",
};

interface Props {
  status: AlignmentStatus | null;
  error: string | null;
  active: boolean;
  /** Why it cannot run now, or null. */
  blocked: string | null;
  timedCount: number;
  onStart: () => void;
  onCancel: () => void;
}

export function AutoTimingPanel({ status, error, active, blocked, timedCount, onStart, onCancel }: Props) {
  const start = () => {
    if (
      timedCount > 0 &&
      !window.confirm(
        `Automatic timing replaces the timing of all ${timedCount} timed words. Continue?`,
      )
    ) {
      return;
    }
    onStart();
  };

  let result: string | null = null;
  if (status?.state === "succeeded") {
    const untimed = status.word_count - status.timed_count;
    result = `Timed ${status.timed_count} of ${status.word_count} words automatically.`;
    if (status.review.length) result += ` ${status.review.length} are marked “check”.`;
    if (untimed) result += ` ${untimed} could not be placed; tap them in.`;
  } else if (status?.state === "cancelled") result = "Automatic timing was cancelled.";

  return (
    <section className="panel flex flex-col gap-3 p-4 text-sm" aria-label="Automatic timing">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-xl">Automatic timing</h2>
        {active ? (
          <button type="button" className="btn btn-ghost px-3 py-1.5 text-sm" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary px-4 py-1.5 text-sm"
            onClick={start}
            disabled={blocked !== null}
          >
            Time automatically
          </button>
        )}
      </div>
      {active && status ? (
        <div className="flex flex-col gap-1.5" role="status">
          <span>
            {status.state === "queued"
              ? "Waiting for the graphics card…"
              : `${STAGES[status.stage ?? "loading"]}${
                  status.stage === "listening" && status.progress !== null
                    ? ` ${Math.round(status.progress * 100)}%`
                    : ""
                }…`}
            {status.device && <span className="text-muted"> · {status.device === "cuda" ? "GPU" : "processor"}</span>}
          </span>
          <progress
            max={100}
            value={status.stage === "listening" && status.progress !== null ? Math.round(status.progress * 100) : undefined}
            aria-label="Automatic timing progress"
            className="[&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:bg-saffron h-1.5 w-full overflow-hidden rounded-full"
          />
          {status.note && <span className="text-saffron">{status.note}</span>}
        </div>
      ) : (
        <p className="text-muted leading-relaxed">
          {blocked ??
            "Listens to the separated vocals and times every word. Replaces existing timings; check and correct the result here."}
        </p>
      )}
      {result && !active && <p role="status">{result}</p>}
      {status?.state === "failed" && !active && (
        <p role="alert" className="text-danger">
          {status.error}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
