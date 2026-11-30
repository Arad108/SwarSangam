"use client";

import { api } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";

const loadHealth = (signal: AbortSignal) => api.health(signal);

export function HealthBanner() {
  const { data, error, reload } = useLoad(loadHealth);

  const problem =
    error ??
    (data?.status === "degraded"
      ? "FFmpeg or ffprobe was not found by the server. Uploads will fail until it is installed."
      : null);
  if (!problem) return null;

  return (
    <div
      role="alert"
      className="border-danger/50 bg-danger/10 mb-6 flex items-center justify-between gap-4 rounded-xl border px-4 py-3 text-sm"
    >
      <span>{problem}</span>
      <button type="button" className="btn btn-ghost" onClick={reload}>
        Check again
      </button>
    </div>
  );
}
