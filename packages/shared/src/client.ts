import type {
  AlignmentStatus,
  ApiErrorBody,
  DraftLine,
  EngineInfo,
  Health,
  Lyrics,
  Processing,
  Project,
  ProjectList,
} from "./contracts";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    /** HTTP status, or 0 when no response was received. */
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface UploadOptions {
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export function errorFromResponse(status: number, body: string): ApiError {
  try {
    const parsed = JSON.parse(body) as Partial<ApiErrorBody>;
    if (parsed.error?.message) {
      return new ApiError(parsed.error.message, parsed.error.code, status);
    }
  } catch {
    // Not JSON; fall through to the generic message.
  }
  return new ApiError(`The server returned an error (HTTP ${status}).`, "http_error", status);
}

const unreachable = () =>
  new ApiError("Cannot reach the SwarSangam server. Is the backend running?", "network_error", 0);

/** Framework-independent client, usable from a browser or React Native. */
export function createApiClient(baseUrl: string) {
  const root = baseUrl.replace(/\/+$/, "");
  const projectPath = (id: string) => `/api/projects/${encodeURIComponent(id)}`;

  async function request(path: string, init?: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(root + path, init);
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      throw unreachable();
    }
    if (!response.ok) throw errorFromResponse(response.status, await response.text());
    return response;
  }

  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    return (await (await request(path, init)).json()) as T;
  }

  return {
    /** Absolute URL for an API-relative path such as Media.url. */
    absoluteUrl: (path: string) => root + path,

    health: (signal?: AbortSignal) => json<Health>("/api/health", { signal }),

    async listProjects(signal?: AbortSignal): Promise<Project[]> {
      return (await json<ProjectList>("/api/projects", { signal })).projects;
    },

    getProject: (id: string, signal?: AbortSignal) => json<Project>(projectPath(id), { signal }),

    createProject: (name: string) =>
      json<Project>("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }),

    async deleteProject(id: string): Promise<void> {
      await request(projectPath(id), { method: "DELETE" });
    },

    engineStatus: (signal?: AbortSignal) =>
      json<EngineInfo>("/api/processing/engine", { signal }),

    /** Queues vocal separation. `force` redoes it even if tracks already exist. */
    startProcessing: (id: string, force = false) =>
      json<Processing>(`${projectPath(id)}/processing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      }),

    cancelProcessing: (id: string) =>
      json<Processing>(`${projectPath(id)}/processing`, { method: "DELETE" }),

    /** Times every word from the vocals track; replaces timings when it finishes. */
    startAlignment: (id: string) =>
      json<AlignmentStatus>(`${projectPath(id)}/lyrics/alignment`, { method: "POST" }),

    alignmentStatus: (id: string, signal?: AbortSignal) =>
      json<AlignmentStatus>(`${projectPath(id)}/lyrics/alignment`, { signal }),

    cancelAlignment: (id: string) =>
      json<AlignmentStatus>(`${projectPath(id)}/lyrics/alignment`, { method: "DELETE" }),

    getLyrics: (id: string, signal?: AbortSignal) =>
      json<Lyrics>(`${projectPath(id)}/lyrics`, { signal }),

    /**
     * Replaces the lyrics. Fails with code `lyrics_changed` (409) when
     * `baseRevision` is no longer the latest, so no one's edits are lost.
     */
    saveLyrics: (id: string, baseRevision: number, lines: DraftLine[]) =>
      json<Lyrics>(`${projectPath(id)}/lyrics`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // Only the fields the API accepts; API responses carry extra ones.
        body: JSON.stringify({
          base_revision: baseRevision,
          lines: lines.map((line) => ({
            id: line.id,
            stanza_start: line.stanza_start,
            words: line.words.map(({ id, text, start, end }) => ({ id, text, start, end })),
          })),
        }),
      }),

    /**
     * Sends the file as the raw request body. Uses XMLHttpRequest because fetch
     * cannot report upload progress.
     */
    uploadMedia(
      id: string,
      file: Blob,
      filename: string,
      { onProgress, signal }: UploadOptions = {},
    ): Promise<Project> {
      return new Promise((resolve, reject) => {
        const aborted = () => new ApiError("Upload cancelled.", "upload_cancelled", 0);
        if (signal?.aborted) return reject(aborted());

        const xhr = new XMLHttpRequest();
        xhr.open("PUT", `${root}${projectPath(id)}/media?filename=${encodeURIComponent(filename)}`);
        xhr.setRequestHeader("Content-Type", "application/octet-stream");
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) onProgress?.(event.loaded / event.total);
        };
        const cancel = () => xhr.abort();
        signal?.addEventListener("abort", cancel);
        xhr.onloadend = () => signal?.removeEventListener("abort", cancel);
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(JSON.parse(xhr.responseText) as Project);
          } else {
            reject(errorFromResponse(xhr.status, xhr.responseText));
          }
        };
        xhr.onerror = () => reject(unreachable());
        xhr.onabort = () => reject(aborted());
        xhr.send(file);
      });
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
