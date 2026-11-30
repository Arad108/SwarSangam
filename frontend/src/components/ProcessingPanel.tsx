"use client";

import {
  formatBytes,
  isProcessingActive,
  type EngineInfo,
  type Processing,
  type ProcessingStage,
  type Project,
  type TrackKind,
} from "@swarsangam/shared";
import { useState } from "react";

import { api, messageOf } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";

const TRACK_LABELS: Record<TrackKind, string> = {
  original_audio: "Original audio",
  vocals: "Vocals",
  instrumental: "Instrumental",
};
const TRACK_ORDER: TrackKind[] = ["instrumental", "vocals", "original_audio"];

const STAGE_LABELS: Record<ProcessingStage, string> = {
  extracting: "Extracting the audio",
  separating: "Separating vocals from music",
  saving: "Saving the tracks",
};

const loadEngine = (signal: AbortSignal) => api.engineStatus(signal);

interface Props {
  project: Project;
  /** Called after an action so that the project is fetched again. */
  onChanged: () => void;
  /** Hide the players, releasing their files, while the project is being deleted. */
  hidePlayers: boolean;
}

export function ProcessingPanel({ project, onChanged, hidePlayers }: Props) {
  const engine = useLoad(loadEngine);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { processing, tracks } = project;
  const active = isProcessingActive(processing);

  async function act(action: () => Promise<Processing>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  const sorted = [...tracks].sort(
    (a, b) => TRACK_ORDER.indexOf(a.kind) - TRACK_ORDER.indexOf(b.kind),
  );
  const unavailable = engine.data !== null && !engine.data.available;

  return (
    <section className="panel mt-6 p-6" aria-labelledby="tracks-heading">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="tracks-heading" className="font-display text-2xl">
            Vocal separation
          </h2>
          <EngineLine engine={engine.data} error={engine.error} onRetry={engine.reload} />
        </div>
        {active ? (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => act(() => api.cancelProcessing(project.id))}
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            className={`btn ${tracks.length ? "btn-ghost" : "btn-primary"}`}
            disabled={busy || unavailable || project.status !== "ready"}
            onClick={() => act(() => api.startProcessing(project.id, tracks.length > 0))}
          >
            {tracks.length
              ? "Separate again"
              : processing.state === "failed" || processing.state === "cancelled"
                ? "Try again"
                : "Separate vocals"}
          </button>
        )}
      </div>

      {active && <Progress processing={processing} />}
      {processing.note && (
        <p className="text-saffron mt-4 text-sm" role="status">
          {processing.note}
        </p>
      )}
      {processing.state === "failed" && (
        <p role="alert" className="text-danger mt-4 text-sm">
          {processing.error}
        </p>
      )}
      {processing.state === "cancelled" && (
        <p className="text-muted mt-4 text-sm">Processing was cancelled.</p>
      )}
      {error && (
        <p role="alert" className="text-danger mt-4 text-sm">
          {error}
        </p>
      )}

      {sorted.length > 0 && !hidePlayers && (
        <>
          <ul className="mt-5 grid gap-4 md:grid-cols-3">
            {sorted.map((track) => (
              <li key={track.kind} className="bg-raised rounded-2xl p-4">
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <span className="font-medium">{TRACK_LABELS[track.kind]}</span>
                  <span className="text-muted text-xs">{formatBytes(track.size_bytes)}</span>
                </div>
                <audio
                  // A new run replaces the file behind the same URL.
                  key={processing.finished_at}
                  src={`${api.absoluteUrl(track.url)}?v=${encodeURIComponent(
                    processing.finished_at ?? "",
                  )}`}
                  aria-label={TRACK_LABELS[track.kind]}
                  controls
                  preload="none"
                  crossOrigin="anonymous"
                  className="w-full"
                />
              </li>
            ))}
          </ul>
          <p className="text-muted mt-4 text-xs">
            Listen to each track on its own to judge the separation. The vocals track holds lead and
            backing voices together, and some instruments may leak between tracks. Open the player to
            mix them in time with the video.
          </p>
        </>
      )}
    </section>
  );
}

function Progress({ processing }: { processing: Processing }) {
  const label =
    processing.state === "queued"
      ? "Waiting to start"
      : processing.stage
        ? STAGE_LABELS[processing.stage]
        : "Working";
  const percent =
    processing.stage === "separating" && processing.progress !== null
      ? Math.round(processing.progress * 100)
      : null;

  return (
    <div className="mt-5">
      <div className="mb-1 flex justify-between text-sm" aria-live="polite">
        <span>
          {label}
          {processing.device && ` on the ${processing.device === "cuda" ? "GPU" : "processor"}`}…
        </span>
        {percent !== null && <span>{percent}%</span>}
      </div>
      {/* Without a value the bar shows as indeterminate. */}
      <progress
        {...(percent !== null ? { value: percent } : {})}
        max={100}
        aria-label={label}
        className="[&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:bg-saffron h-2 w-full overflow-hidden rounded-full"
      />
      <p className="text-muted mt-2 text-xs">
        This can take several minutes. You can leave this page; processing continues while the server
        runs.
      </p>
    </div>
  );
}

function EngineLine({
  engine,
  error,
  onRetry,
}: {
  engine: EngineInfo | null;
  error: string | null;
  onRetry: () => void;
}) {
  if (error || (engine && !engine.available)) {
    return (
      <p role="alert" className="text-danger mt-1 max-w-xl text-sm">
        {error ?? engine?.detail}{" "}
        <button type="button" className="underline" onClick={onRetry}>
          Check again
        </button>
      </p>
    );
  }
  if (!engine) return <p className="text-muted mt-1 text-sm">Checking the separation engine…</p>;
  const hardware =
    engine.device === "cuda" ? (engine.device_name ?? "NVIDIA GPU") : "the processor (CPU)";
  return (
    <p className="text-muted mt-1 text-sm">
      {engine.engine} · {engine.model} · runs on {hardware}
      {engine.detail && ` · ${engine.detail}`}
    </p>
  );
}
