"use client";

import {
  formatBytes,
  formatDuration,
  isProcessingActive,
  type Media,
  type Project,
} from "@swarsangam/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { api, messageOf } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { useMediaUpload } from "@/lib/useMediaUpload";

import { ConfirmDelete } from "./ConfirmDelete";
import { FilePicker } from "./FilePicker";
import { LyricsSummary } from "./lyrics/LyricsSummary";
import { OriginalMedia } from "./OriginalMedia";
import { ProcessingPanel } from "./ProcessingPanel";
import { StatusBadge } from "./StatusBadge";
import { UploadProgress } from "./UploadProgress";

const POLL_MILLISECONDS = 1500;

export function ProjectDetail({ projectId }: { projectId: string }) {
  const router = useRouter();
  const load = useCallback(
    (signal: AbortSignal) => api.getProject(projectId, signal),
    [projectId],
  );
  const { data: project, error, reload, setData } = useLoad(load);
  const [confirming, setConfirming] = useState(false);

  // Follow a running job. Each response schedules the next request, so slow
  // responses never pile up, and polling resumes after a failed request.
  const active = project !== null && isProcessingActive(project.processing);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(reload, POLL_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [active, project, error, reload]);

  if (!project) {
    return (
      <div>
        <BackLink />
        {error ? (
          <p role="alert" className="text-danger">
            {error}{" "}
            <button type="button" className="underline" onClick={reload}>
              Retry
            </button>
          </p>
        ) : (
          <p className="text-muted">Loading…</p>
        )}
      </div>
    );
  }

  return (
    <div>
      <BackLink />
      {error && (
        <p role="alert" className="text-danger mb-4 text-sm">
          {error}{" "}
          <button type="button" className="underline" onClick={reload}>
            Retry
          </button>
        </p>
      )}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <h1 className="font-display break-words text-4xl leading-snug">{project.name}</h1>
          <StatusBadge project={project} />
        </div>
        <div className="flex flex-wrap gap-3">
          {project.status === "ready" && (
            <Link
              href={`/projects/${project.id}/play`}
              className={`btn ${project.tracks.length ? "btn-primary" : "btn-ghost"}`}
            >
              Open player
            </Link>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => setConfirming(true)}>
            Delete project
          </button>
        </div>
      </div>

      {project.media ? (
        <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
          <div>
            {/* Unmounted while deleting so the server can release the file. */}
            {project.status === "ready" && !confirming ? (
              <OriginalMedia media={project.media} src={api.absoluteUrl(project.media.url)} />
            ) : (
              <div className="panel text-muted flex aspect-video items-center justify-center p-6 text-center">
                {project.status === "ready"
                  ? "Preview paused"
                  : "The original file is no longer in storage. Delete this project and upload the song again."}
              </div>
            )}
          </div>
          <aside>
            <MediaDetails media={project.media} />
          </aside>
        </div>
      ) : (
        <AddMedia projectId={project.id} onImported={setData} />
      )}

      {project.media && (
        <ProcessingPanel project={project} onChanged={reload} hidePlayers={confirming} />
      )}

      <LyricsSummary projectId={project.id} canTime={project.status === "ready"} />

      {confirming && (
        <ConfirmDelete
          projectName={project.name}
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            await api.deleteProject(project.id);
            router.push("/");
          }}
        />
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/" className="text-muted hover:text-cream mb-4 inline-block text-sm">
      ← All songs
    </Link>
  );
}

function AddMedia({
  projectId,
  onImported,
}: {
  projectId: string;
  onImported: (project: Project) => void;
}) {
  const { progress, check, upload, cancel } = useMediaUpload();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await check(file);
      onImported(await upload(projectId, file));
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel mx-auto flex max-w-xl flex-col gap-4 p-6">
      <h2 className="font-display text-2xl">Add the song</h2>
      <FilePicker file={file} onSelect={setFile} disabled={busy} />
      <p className="text-muted text-xs">
        Upload only media you own or have permission to process. Files stay on this computer.
      </p>
      {error && (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
      {progress !== null ? (
        <UploadProgress progress={progress} onCancel={cancel} />
      ) : (
        <button type="button" className="btn btn-primary" onClick={submit} disabled={!file || busy}>
          {busy ? "Working…" : "Upload"}
        </button>
      )}
    </div>
  );
}

function MediaDetails({ media }: { media: Media }) {
  const rows: [string, string][] = [
    ["File", media.original_filename],
    ["Duration", formatDuration(media.duration_seconds)],
    ["Size", formatBytes(media.size_bytes)],
    [
      "Video",
      media.has_video ? `${media.video_codec} · ${media.width}×${media.height}` : "None",
    ],
    [
      "Audio",
      [
        media.audio_codec,
        media.sample_rate && `${media.sample_rate / 1000} kHz`,
        media.channels && `${media.channels} ch`,
      ]
        .filter(Boolean)
        .join(" · "),
    ],
  ];

  return (
    <section className="panel p-5">
      <h2 className="font-display mb-3 text-xl">Original media</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="break-all text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
