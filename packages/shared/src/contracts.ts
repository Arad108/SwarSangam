/** API contracts. Mirrors backend/app/schemas/. */

export type ProjectStatus = "awaiting_media" | "ready" | "media_missing";
export type TrackKind = "original_audio" | "vocals" | "instrumental";
export type MediaFormat = "mp4" | "mov" | "mp3" | "wav";

export const PROJECT_NAME_MAX = 120;

export interface Media {
  original_filename: string;
  format: MediaFormat;
  size_bytes: number;
  sha256: string;
  duration_seconds: number;
  has_video: boolean;
  video_codec: string | null;
  width: number | null;
  height: number | null;
  video_start_seconds: number | null;
  audio_codec: string;
  sample_rate: number | null;
  channels: number | null;
  audio_start_seconds: number | null;
  /** False when common browsers are unlikely to decode this media. */
  browser_playable: boolean;
  /** ISO 8601, UTC. */
  imported_at: string;
  /** Path relative to the API base URL. */
  url: string;
}

export interface AudioTrack {
  kind: TrackKind;
  size_bytes: number;
  /** Path relative to the API base URL. */
  url: string;
}

export type ProcessingState =
  | "not_started"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";
export type ProcessingStage = "extracting" | "separating" | "saving";
export type Device = "cpu" | "cuda";

export interface Processing {
  state: ProcessingState;
  stage: ProcessingStage | null;
  /** Fraction of the separation stage, 0 to 1. Null while unknown. */
  progress: number | null;
  device: Device | null;
  note: string | null;
  error: string | null;
  created_at: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface EngineInfo {
  available: boolean;
  engine: string;
  model: string;
  device: Device | null;
  device_name: string | null;
  device_memory_bytes: number | null;
  detail: string | null;
  busy: boolean;
}

export const isProcessingActive = (processing: Processing) =>
  processing.state === "queued" || processing.state === "running";

export interface Project {
  id: string;
  name: string;
  status: ProjectStatus;
  created_at: string;
  updated_at: string;
  media: Media | null;
  tracks: AudioTrack[];
  processing: Processing;
}

export interface ProjectList {
  projects: Project[];
}

export interface ToolStatus {
  available: boolean;
  version: string | null;
}

export interface Health {
  status: "ok" | "degraded";
  ffmpeg: ToolStatus;
  ffprobe: ToolStatus;
  storage_free_bytes: number;
  max_upload_bytes: number;
  allowed_extensions: string[];
}

/**
 * A word as edited. `start` and `end` are seconds on the original media's
 * timeline: both numbers, or both null while the word is not timed.
 */
export interface DraftWord {
  id: string;
  text: string;
  start: number | null;
  end: number | null;
}

export interface DraftLine {
  id: string;
  /** The line begins a new verse or chorus. */
  stanza_start: boolean;
  words: DraftWord[];
}

/** A word as returned by the API, with its place in the song. */
export interface LyricWord extends DraftWord {
  line_id: string;
  /** Position in the whole song, from 0. */
  sequence: number;
}

export interface LyricLine extends DraftLine {
  words: LyricWord[];
}

export interface Lyrics {
  /** Increases on every save; 0 when the project has no lyrics yet. */
  revision: number;
  updated_at: string | null;
  lines: LyricLine[];
  word_count: number;
  timed_count: number;
}

export type AlignmentState = "not_started" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type AlignmentStage = "loading" | "listening" | "aligning" | "saving";

/** Automatic timing of a project's lyrics. Kept in server memory only. */
export interface AlignmentStatus {
  state: AlignmentState;
  stage: AlignmentStage | null;
  /** Fraction of the current stage, 0 to 1, or null while unknown. */
  progress: number | null;
  device: Device | null;
  note: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  word_count: number;
  timed_count: number;
  /** Ids of words worth checking: low confidence, or not placed. */
  review: string[];
  /** Lyrics revision the result was saved as. */
  revision: number | null;
}

export const isAlignmentActive = (status: AlignmentStatus) =>
  status.state === "queued" || status.state === "running";

/** Limits enforced by the API (backend/app/schemas/lyrics.py). */
export const LYRICS_LIMITS = {
  wordChars: 100,
  lineWords: 100,
  lines: 1000,
  words: 10000,
} as const;

export interface ApiErrorBody {
  error: { code: string; message: string };
}
