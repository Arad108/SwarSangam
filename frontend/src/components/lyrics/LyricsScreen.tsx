"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";

import { api } from "@/lib/api";
import { useAlignment } from "@/lib/lyrics/useAlignment";
import { useLyricsDocument } from "@/lib/lyrics/useLyricsDocument";
import { useLoad } from "@/lib/useLoad";

import { AutoTimingPanel } from "./AutoTimingPanel";
import { LyricsTextEditor } from "./LyricsTextEditor";
import { TimingEditor } from "./TimingEditor";

export type LyricsTab = "text" | "timing";

export function LyricsScreen({ projectId, initialTab }: { projectId: string; initialTab: LyricsTab }) {
  const loadProject = useCallback((signal: AbortSignal) => api.getProject(projectId, signal), [projectId]);
  const { data: project, error: projectError, reload: reloadProject } = useLoad(loadProject);
  const doc = useLyricsDocument(projectId);
  const [tab, setTab] = useState<LyricsTab>(initialTab);
  const [dirty, setDirty] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [review, setReview] = useState<string[]>([]);
  const alignment = useAlignment(projectId, (finished) => {
    setReview(finished.review);
    setDirty(false);
    doc.reload(); // the editor restarts from the newly timed lyrics
  });

  // Warn before closing the tab with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const switchTab = (next: LyricsTab) => {
    if (next === tab) return;
    if (dirty) {
      setBlocked(true);
      return;
    }
    setBlocked(false);
    setTab(next);
    window.history.replaceState(null, "", window.location.pathname + (next === "timing" ? "?tab=timing" : ""));
  };

  // After reopening the page, restore the marks of the last automatic timing if
  // the lyrics have not been saved since.
  const restored = useRef(false);
  const lastRun = alignment.status;
  const savedRevision = doc.lyrics?.revision;
  useEffect(() => {
    if (restored.current || !lastRun || savedRevision === undefined) return;
    restored.current = true;
    if (lastRun.state === "succeeded" && lastRun.revision === savedRevision) setReview(lastRun.review);
  }, [lastRun, savedRevision]);

  const reload = () => {
    setDirty(false);
    setReview([]);
    doc.reload();
  };

  const leave = (event: MouseEvent) => {
    if (dirty && !window.confirm("Leave without saving your changes?")) event.preventDefault();
  };

  const error = projectError ?? doc.loadError;
  if (error) {
    return (
      <p role="alert" className="text-danger">
        {error}{" "}
        <button
          type="button"
          className="underline"
          onClick={() => {
            reloadProject();
            doc.reload();
          }}
        >
          Retry
        </button>
      </p>
    );
  }
  if (!project || !doc.lyrics) return <p className="text-muted">Loading…</p>;

  const tabButton = (value: LyricsTab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === value}
      onClick={() => switchTab(value)}
      className={`rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ${
        tab === value ? "bg-cream text-ink" : "text-cream hover:bg-raised"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href={`/projects/${project.id}`} onClick={leave} className="text-muted hover:text-cream text-sm">
            ← Project details
          </Link>
          <h1 className="font-display mt-1 text-4xl leading-snug break-words">
            Lyrics · {project.name}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="tablist" aria-label="Lyrics editor" className="border-line flex gap-1 rounded-full border p-1">
            {tabButton("text", "Text")}
            {tabButton("timing", "Timing")}
          </div>
          {project.status === "ready" && (
            <Link href={`/projects/${project.id}/play`} onClick={leave} className="btn btn-ghost">
              Open player
            </Link>
          )}
        </div>
      </div>
      {blocked && dirty && (
        <p role="alert" className="text-saffron text-sm">
          Save or discard your changes before switching.
        </p>
      )}

      {tab === "text" ? (
        <LyricsTextEditor
          key={doc.loads}
          lyrics={doc.lyrics}
          save={doc.save}
          saveState={doc.saveState}
          saveError={doc.saveError}
          onReload={reload}
          onDirtyChange={setDirty}
        />
      ) : project.status === "ready" && project.media ? (
        <TimingEditor
          key={doc.loads}
          media={project.media}
          lyrics={doc.lyrics}
          save={doc.save}
          saveState={doc.saveState}
          saveError={doc.saveError}
          onReload={reload}
          onDirtyChange={setDirty}
          review={review}
          aside={
            <AutoTimingPanel
              status={alignment.status}
              error={alignment.error}
              active={alignment.active}
              blocked={
                !project.tracks.some((track) => track.kind === "vocals")
                  ? "Separate the vocals on the project page first: automatic timing listens to the vocals track."
                  : doc.lyrics.word_count === 0
                    ? "Write the lyrics first."
                    : dirty || doc.saveState === "saving"
                      ? "Waiting for your changes to save…"
                      : null
              }
              timedCount={doc.lyrics.timed_count}
              onStart={alignment.start}
              onCancel={alignment.cancel}
            />
          }
        />
      ) : (
        <div className="panel text-muted p-8 text-center">
          Upload the song first: timing needs its audio.
        </div>
      )}
    </div>
  );
}
