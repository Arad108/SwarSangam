"use client";

import { withMode, type Lyrics, type Project } from "@swarsangam/shared";
import Link from "next/link";
import { useCallback, useEffect, useRef } from "react";

import { api } from "@/lib/api";
import { useMediaState } from "@/lib/audio/useMediaState";
import { useSingAlongPlayer } from "@/lib/audio/useSingAlongPlayer";
import { useLyricsOffset } from "@/lib/lyrics/useLyricsOffset";
import { useFullscreen } from "@/lib/useFullscreen";

import { LiveLyrics } from "../lyrics/LiveLyrics";
import { LyricsOffsetControl } from "./LyricsOffsetControl";
import { MixerPanel } from "./MixerPanel";
import { MODES } from "./ModeButtons";
import { TransportBar } from "./TransportBar";

const SKIP_SECONDS = 5;

interface Props {
  project: Project;
  lyrics: Lyrics | null;
  lyricsError: string | null;
}

export function SingAlongPlayer({ project, lyrics, lyricsError }: Props) {
  const media = project.media!;
  const player = useSingAlongPlayer(project);
  const [offset, setOffset] = useLyricsOffset();
  const { videoRef } = player;
  // The video is the clock for the lyrics too; the offset moves them for slow speakers.
  const getLyricsTime = useCallback(() => (videoRef.current?.currentTime ?? 0) - offset, [videoRef, offset]);
  const timed = (lyrics?.timed_count ?? 0) > 0;
  const clock = useMediaState(player.videoRef);
  const stageRef = useRef<HTMLDivElement>(null);
  const [fullscreen, toggleFullscreen] = useFullscreen(stageRef);
  const ready = player.source !== "loading";
  const stems = player.source === "stems";

  // Keyboard shortcuts, except while typing in a field.
  const { toggle, seek, restart, setMixer, mixer } = player;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (target?.closest("input, select, textarea")) return;
      if (event.key === " " && target?.closest("button")) return; // the button handles it
      const video = player.videoRef.current;
      if (!video || !ready) return;
      const shortcut = MODES.find(({ key }) => key === event.key);
      if (event.key === " " || event.key === "k") toggle();
      else if (event.key === "ArrowLeft") seek(video.currentTime - SKIP_SECONDS);
      else if (event.key === "ArrowRight") seek(video.currentTime + SKIP_SECONDS);
      else if (event.key === "Home") restart();
      else if (event.key === "f") toggleFullscreen();
      else if (shortcut && stems) setMixer(withMode(mixer, shortcut.mode));
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [player.videoRef, ready, stems, toggle, seek, restart, toggleFullscreen, setMixer, mixer]);

  const notice =
    player.source === "loading"
      ? "Preparing the separated tracks…"
      : stems
        ? null
        : project.tracks.length === 0
          ? "Playing the original audio. Separate the vocals on the project page to control voice and music separately."
          : "Playing the original audio.";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href={`/projects/${project.id}`} className="text-muted hover:text-cream text-sm">
            ← Project details
          </Link>
          <h1 className="font-display mt-1 text-4xl leading-snug break-words">{project.name}</h1>
        </div>
        <span
          className={`rounded-full border px-3 py-0.5 text-xs ${
            stems ? "border-emerald-400/60 text-emerald-300" : "border-line text-muted"
          }`}
        >
          {stems ? "Separated tracks" : player.source === "loading" ? "Loading tracks" : "Original audio"}
        </span>
      </div>

      {player.error && (
        <p role="alert" className="text-danger text-sm">
          {player.error}
        </p>
      )}

      <div
        ref={stageRef}
        className={`relative flex flex-col overflow-hidden bg-black ${
          fullscreen ? "h-screen" : "border-line rounded-3xl border"
        }`}
      >
        <div className={`relative ${fullscreen ? "min-h-0 flex-1" : ""}`}>
          <video
            ref={player.videoRef}
            src={api.absoluteUrl(media.url)}
            crossOrigin="anonymous"
            playsInline
            preload="auto"
            onClick={ready ? toggle : undefined}
            className={`block w-full bg-black object-contain ${
              fullscreen ? "h-full" : "aspect-video max-h-[70vh]"
            }`}
          />
          {!media.has_video && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[radial-gradient(ellipse_at_center,rgb(217_87_30/0.25),transparent_70%)] px-6 text-center">
              <span className="font-display text-5xl leading-tight">{project.name}</span>
              <span className="text-muted text-sm">Audio only</span>
            </div>
          )}
          {player.source === "loading" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70">
              <span className="text-sm">Preparing the separated tracks…</span>
              <progress
                value={Math.round(player.loadProgress * 100)}
                max={100}
                aria-label="Loading tracks"
                className="[&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:bg-saffron h-1.5 w-56 overflow-hidden rounded-full"
              />
            </div>
          )}
          {clock.buffering && (
            <div className="pointer-events-none absolute top-4 right-4 rounded-full bg-black/70 px-3 py-1 text-xs">
              Buffering…
            </div>
          )}
        </div>
        {timed ? (
          <div className="bg-gradient-to-b from-black to-[#120c08]">
            <LiveLyrics lines={lyrics!.lines} getTime={getLyricsTime} large={fullscreen} />
          </div>
        ) : lyrics && lyrics.word_count > 0 ? (
          <p className="text-muted bg-black px-4 py-4 text-center text-sm">
            The lyrics are not timed yet.{" "}
            <Link href={`/projects/${project.id}/lyrics?tab=timing`} className="text-saffron underline">
              Time the words
            </Link>{" "}
            to see them here.
          </p>
        ) : null}
        <TransportBar
          time={clock.time}
          duration={clock.duration || media.duration_seconds}
          paused={clock.paused}
          disabled={!ready}
          onToggle={toggle}
          onSeek={seek}
          onRestart={restart}
          mixer={mixer}
          onMixer={setMixer}
          mixerEnabled={stems}
          fullscreen={fullscreen}
          onFullscreen={toggleFullscreen}
        />
      </div>

      <MixerPanel mixer={mixer} onChange={setMixer} enabled={stems} notice={notice} />

      {timed ? (
        <LyricsOffsetControl offset={offset} onChange={setOffset} />
      ) : (
        <p className="text-muted text-sm">
          {lyricsError ? `Lyrics could not be loaded: ${lyricsError} ` : null}
          {!lyricsError && !lyrics?.word_count ? "No lyrics yet. " : null}
          <Link href={`/projects/${project.id}/lyrics`} className="text-saffron underline">
            {lyrics?.word_count ? "Edit the lyrics" : "Add lyrics"}
          </Link>
        </p>
      )}

      <p className="text-muted text-xs">
        Keys: Space play or pause · ← → skip 5 seconds · Home restart · 1 2 3 vocal modes · F full
        screen
      </p>
    </div>
  );
}
