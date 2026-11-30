"use client";

import {
  DEFAULT_MIXER,
  gainsOf,
  parseMixer,
  SyncController,
  type MixerSettings,
  type Project,
} from "@swarsangam/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, messageOf } from "@/lib/api";

import { WebAudioStemOutput } from "./WebAudioStemOutput";

/** Where the sound comes from: the separated stems, or the media's own audio. */
export type AudioSource = "loading" | "stems" | "original";

const MIXER_STORAGE_KEY = "swarsangam.mixer";

declare global {
  interface Window {
    /** Development-only handle for inspecting playback. */
    __swarsangamPlayer?: { video: HTMLVideoElement; output: WebAudioStemOutput; sync: SyncController };
  }
}

function stemUrls(project: Project) {
  const version = encodeURIComponent(project.processing.finished_at ?? "");
  const url = (kind: "vocals" | "instrumental") => {
    const track = project.tracks.find((item) => item.kind === kind);
    return track ? `${api.absoluteUrl(track.url)}?v=${version}` : null;
  };
  const vocals = url("vocals");
  const instrumental = url("instrumental");
  return vocals && instrumental ? { vocals, instrumental } : null;
}

export function useSingAlongPlayer(project: Project) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const outputRef = useRef<WebAudioStemOutput | null>(null);
  const urls = stemUrls(project);
  const vocalsUrl = urls?.vocals ?? null;
  const instrumentalUrl = urls?.instrumental ?? null;

  const [source, setSource] = useState<AudioSource>(urls ? "loading" : "original");
  const [loadProgress, setLoadProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [mixer, setMixerState] = useState<MixerSettings>(DEFAULT_MIXER);

  // Restore the last mix. Storage can be unavailable, so failures are ignored.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(MIXER_STORAGE_KEY);
      if (saved) setMixerState(parseMixer(JSON.parse(saved)));
    } catch {
      // Keep the defaults.
    }
  }, []);

  const setMixer = useCallback((next: MixerSettings) => {
    setMixerState(next);
    try {
      localStorage.setItem(MIXER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Not remembered; still applied.
    }
  }, []);

  // Download and decode the stems.
  useEffect(() => {
    if (!vocalsUrl || !instrumentalUrl) {
      setSource("original");
      return;
    }
    setSource("loading");
    setLoadProgress(0);
    const output = new WebAudioStemOutput();
    const controller = new AbortController();
    output
      .load({ vocals: vocalsUrl, instrumental: instrumentalUrl }, setLoadProgress, controller.signal)
      .then(
        () => {
          outputRef.current = output;
          setSource("stems");
        },
        (caught: unknown) => {
          if (controller.signal.aborted) return;
          setError(`${messageOf(caught)} Playing the original audio instead.`);
          setSource("original");
        },
      );
    return () => {
      controller.abort();
      outputRef.current = null;
      output.close();
    };
  }, [vocalsUrl, instrumentalUrl]);

  // Follow the video with the stems once they are ready.
  useEffect(() => {
    const video = videoRef.current;
    const output = outputRef.current;
    if (source !== "stems" || !video || !output) return;
    video.muted = true; // the stems replace the video's own sound
    const sync = new SyncController(video, output);
    sync.attach();
    if (process.env.NODE_ENV !== "production") window.__swarsangamPlayer = { video, output, sync };
    return () => {
      sync.detach();
      video.muted = false;
      if (window.__swarsangamPlayer?.sync === sync) delete window.__swarsangamPlayer;
    };
  }, [source]);

  // Apply the mix. Gain changes never touch the timeline.
  useEffect(() => {
    if (source === "stems") outputRef.current?.setGains(gainsOf(mixer));
  }, [mixer, source]);

  const play = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    setError(null);
    try {
      // Browsers only let audio start from a user gesture, so resume here.
      await outputRef.current?.resume();
      if (video.ended) video.currentTime = 0;
      await video.play();
    } catch (caught) {
      setError(`Playback could not start: ${messageOf(caught)}`);
    }
  }, []);

  const pause = useCallback(() => videoRef.current?.pause(), []);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (video?.paused || video?.ended) void play();
    else pause();
  }, [play, pause]);

  const seek = useCallback((seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const end = Number.isFinite(video.duration) ? video.duration : seconds;
    video.currentTime = Math.min(Math.max(0, seconds), end);
  }, []);

  const restart = useCallback(() => {
    seek(0);
    void play();
  }, [seek, play]);

  return {
    videoRef,
    source,
    loadProgress,
    error,
    mixer,
    setMixer,
    play,
    pause,
    toggle,
    seek,
    restart,
  };
}
