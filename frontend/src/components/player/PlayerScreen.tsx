"use client";

import type { Lyrics, Project } from "@swarsangam/shared";
import Link from "next/link";
import { useCallback } from "react";

import { api, messageOf } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";

import { SingAlongPlayer } from "./SingAlongPlayer";

interface Loaded {
  project: Project;
  lyrics: Lyrics | null;
  lyricsError: string | null;
}

export function PlayerScreen({ projectId }: { projectId: string }) {
  const load = useCallback(
    async (signal: AbortSignal): Promise<Loaded> => {
      // Lyrics are optional: the player still works if they fail to load.
      const lyrics = api.getLyrics(projectId, signal).then(
        (value) => ({ lyrics: value, lyricsError: null }),
        (caught: unknown) => ({ lyrics: null, lyricsError: messageOf(caught) }),
      );
      const project = await api.getProject(projectId, signal);
      return { project, ...(await lyrics) };
    },
    [projectId],
  );
  const { data, error, reload } = useLoad(load);

  if (error) {
    return (
      <p role="alert" className="text-danger">
        {error}{" "}
        <button type="button" className="underline" onClick={reload}>
          Retry
        </button>
      </p>
    );
  }
  if (!data) return <p className="text-muted">Loading…</p>;
  const { project, lyrics, lyricsError } = data;
  if (project.status !== "ready" || !project.media) {
    return (
      <div className="panel p-8 text-center">
        <p className="text-muted">This project has no playable media yet.</p>
        <Link href={`/projects/${project.id}`} className="btn btn-ghost mt-4">
          Back to the project
        </Link>
      </div>
    );
  }
  return <SingAlongPlayer project={project} lyrics={lyrics} lyricsError={lyricsError} />;
}
