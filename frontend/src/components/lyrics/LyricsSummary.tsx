"use client";

import Link from "next/link";
import { useCallback } from "react";

import { api } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";

/** The lyrics section of the project page. */
export function LyricsSummary({ projectId, canTime }: { projectId: string; canTime: boolean }) {
  const load = useCallback((signal: AbortSignal) => api.getLyrics(projectId, signal), [projectId]);
  const { data: lyrics, error, reload } = useLoad(load);

  let summary: string;
  if (error) summary = error;
  else if (!lyrics) summary = "Loading…";
  else if (!lyrics.word_count) summary = "No lyrics yet.";
  else if (lyrics.timed_count === lyrics.word_count) {
    summary = `${lyrics.lines.length} lines, ${lyrics.word_count} words, all timed.`;
  } else {
    summary = `${lyrics.lines.length} lines, ${lyrics.word_count} words, ${lyrics.timed_count} timed.`;
  }

  return (
    <section className="panel mt-6 flex flex-wrap items-center justify-between gap-4 p-6">
      <div>
        <h2 className="font-display text-2xl">Lyrics</h2>
        <p className={`mt-1 text-sm ${error ? "text-danger" : "text-muted"}`} role={error ? "alert" : undefined}>
          {summary}{" "}
          {error && (
            <button type="button" className="underline" onClick={reload}>
              Retry
            </button>
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Link href={`/projects/${projectId}/lyrics`} className="btn btn-ghost">
          {lyrics?.word_count ? "Edit lyrics" : "Add lyrics"}
        </Link>
        {canTime && lyrics?.word_count ? (
          <Link
            href={`/projects/${projectId}/lyrics?tab=timing`}
            className={`btn ${lyrics.timed_count < lyrics.word_count ? "btn-primary" : "btn-ghost"}`}
          >
            Time the words
          </Link>
        ) : null}
      </div>
    </section>
  );
}
