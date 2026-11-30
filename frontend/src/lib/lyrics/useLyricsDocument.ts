"use client";

import { ApiError, type DraftLine, type Lyrics } from "@swarsangam/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, messageOf } from "@/lib/api";

export type SaveState = "idle" | "saving" | "saved" | "error" | "conflict";

/**
 * The saved lyrics of a project, and saving new versions of them. Saves run one
 * after another, each from the revision the previous one produced, so an
 * autosave and a manual save can never race each other.
 */
export function useLyricsDocument(projectId: string) {
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const revision = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [attempt, setAttempt] = useState(0);
  /** Counts completed loads, so editors can start fresh from reloaded lyrics. */
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    api.getLyrics(projectId, controller.signal).then(
      (loaded) => {
        revision.current = loaded.revision;
        setLyrics(loaded);
        setLoads((value) => value + 1);
        setSaveState("idle");
        setSaveError(null);
      },
      (caught: unknown) => {
        if (!controller.signal.aborted) setLoadError(messageOf(caught));
      },
    );
    return () => controller.abort();
  }, [projectId, attempt]);

  const save = useCallback(
    (lines: DraftLine[]): Promise<Lyrics> => {
      const run = async () => {
        setSaveState("saving");
        try {
          const saved = await api.saveLyrics(projectId, revision.current, lines);
          revision.current = saved.revision;
          setLyrics(saved);
          setSaveState("saved");
          setSaveError(null);
          return saved;
        } catch (caught) {
          const conflict = caught instanceof ApiError && caught.code === "lyrics_changed";
          setSaveState(conflict ? "conflict" : "error");
          setSaveError(messageOf(caught));
          throw caught;
        }
      };
      const next = queue.current.then(run, run);
      queue.current = next.catch(() => undefined);
      return next;
    },
    [projectId],
  );

  /** Discards local state and loads the latest saved lyrics. */
  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  return { lyrics, loads, loadError, save, saveState, saveError, reload };
}
