"use client";

import {
  formatBytes,
  formatDuration,
  isProcessingActive,
  PROJECT_NAME_MAX,
  type Project,
} from "@swarsangam/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { api, messageOf } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { useMediaUpload } from "@/lib/useMediaUpload";

import { ConfirmDelete } from "./ConfirmDelete";
import { FilePicker } from "./FilePicker";
import { StatusBadge } from "./StatusBadge";
import { UploadProgress } from "./UploadProgress";

const loadProjects = (signal: AbortSignal) => api.listProjects(signal);

export function ProjectLibrary() {
  const { data: projects, error, reload } = useLoad(loadProjects);
  const [doomed, setDoomed] = useState<Project | null>(null);

  const active = projects?.some((project) => isProcessingActive(project.processing)) ?? false;
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(reload, 3000);
    return () => clearTimeout(timer);
  }, [active, projects, reload]);

  return (
    <div className="grid gap-10 lg:grid-cols-[22rem_1fr]">
      <NewProjectForm onChanged={reload} />

      <section aria-labelledby="songs-heading">
        <h2 id="songs-heading" className="font-display mb-4 text-2xl">
          Your songs
        </h2>
        {error && (
          <p role="alert" className="text-danger text-sm">
            {error}{" "}
            <button type="button" className="underline" onClick={reload}>
              Retry
            </button>
          </p>
        )}
        {!error && projects === null && <p className="text-muted">Loading…</p>}
        {!error && projects?.length === 0 && (
          <div className="panel text-muted p-10 text-center">
            No songs yet. Create your first project to begin.
          </div>
        )}
        <ul className="grid gap-4 sm:grid-cols-2">
          {projects?.map((project) => (
            <li key={project.id} className="panel hover:border-saffron/50 flex flex-col p-5">
              <Link href={`/projects/${project.id}`} className="flex-1">
                <h3 className="font-display break-words text-2xl leading-snug">{project.name}</h3>
                <p className="text-muted mt-2 text-sm">
                  {project.media
                    ? `${project.media.has_video ? "Video" : "Audio"} · ${formatDuration(
                        project.media.duration_seconds,
                      )} · ${formatBytes(project.media.size_bytes)}`
                    : "No media uploaded"}
                </p>
              </Link>
              <div className="mt-5 flex items-center justify-between gap-3">
                <StatusBadge project={project} />
                <button
                  type="button"
                  className="text-muted hover:text-danger cursor-pointer text-sm"
                  onClick={() => setDoomed(project)}
                  aria-label={`Delete ${project.name}`}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {doomed && (
        <ConfirmDelete
          projectName={doomed.name}
          onClose={() => setDoomed(null)}
          onConfirm={async () => {
            await api.deleteProject(doomed.id);
            setDoomed(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function NewProjectForm({ onChanged }: { onChanged: () => void }) {
  const router = useRouter();
  const { progress, check, upload, cancel } = useMediaUpload();
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    let created: Project | null = null;
    try {
      if (file) await check(file);
      created = await api.createProject(name);
      if (file) await upload(created.id, file);
      router.push(`/projects/${created.id}`);
    } catch (caught) {
      // Do not leave an empty project behind when its upload fails.
      let message = messageOf(caught);
      if (created) {
        try {
          await api.deleteProject(created.id);
        } catch {
          message += " An empty project was left in your list; you can delete it.";
        }
        onChanged();
      }
      setError(message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="panel flex h-fit flex-col gap-4 p-6">
      <h2 className="font-display text-2xl">New song</h2>
      <label className="flex flex-col gap-2 text-sm">
        Project name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={PROJECT_NAME_MAX}
          required
          disabled={busy}
          placeholder="महाराणा प्रताप"
          className="border-line bg-ink focus:border-saffron rounded-xl border px-4 py-2.5 text-base outline-none"
        />
      </label>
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
        <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
          {busy ? "Working…" : file ? "Create and upload" : "Create project"}
        </button>
      )}
    </form>
  );
}
