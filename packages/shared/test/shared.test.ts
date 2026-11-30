import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  createApiClient,
  formatBytes,
  formatDuration,
  isProcessingActive,
  uploadProblem,
  type Processing,
} from "../src";

afterEach(() => vi.unstubAllGlobals());

const respond = (status: number, body: string | null) =>
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status })));

describe("api client", () => {
  const api = createApiClient("http://api.test/");

  it("builds URLs without doubled slashes", () => {
    expect(api.absoluteUrl("/api/health")).toBe("http://api.test/api/health");
  });

  it("surfaces the server's error message and code", async () => {
    respond(404, JSON.stringify({ error: { code: "project_not_found", message: "Project not found." } }));
    await expect(api.getProject("x")).rejects.toMatchObject({
      message: "Project not found.",
      code: "project_not_found",
      status: 404,
    });
  });

  it("copes with non-JSON error responses", async () => {
    respond(500, "boom");
    await expect(api.listProjects()).rejects.toMatchObject({ code: "http_error", status: 500 });
  });

  it("reports an unreachable server", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("failed")));
    const error = await api.health().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "network_error", status: 0 });
  });

  it("accepts an empty delete response", async () => {
    respond(204, null);
    await expect(api.deleteProject("x")).resolves.toBeUndefined();
  });

  it("starts and cancels processing", async () => {
    const fetchSpy = vi.fn().mockImplementation(async () => new Response("{}", { status: 202 }));
    vi.stubGlobal("fetch", fetchSpy);

    await api.startProcessing("abc", true);
    await api.cancelProcessing("abc");

    const [start, cancel] = fetchSpy.mock.calls;
    expect(start?.[0]).toBe("http://api.test/api/projects/abc/processing");
    expect(start?.[1]).toMatchObject({ method: "POST", body: '{"force":true}' });
    expect(cancel?.[1]).toMatchObject({ method: "DELETE" });
  });
});

describe("processing state", () => {
  it("is active only while queued or running", () => {
    const states = ["not_started", "queued", "running", "succeeded", "failed", "cancelled"] as const;
    const active = states.filter((state) => isProcessingActive({ state } as Processing));
    expect(active).toEqual(["queued", "running"]);
  });
});

describe("formatting", () => {
  it("formats durations", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65.4)).toBe("1:05");
    expect(formatDuration(3661)).toBe("1:01:01");
  });

  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2 * 1024 ** 3)).toBe("2.0 GB");
  });

  it("checks files before upload", () => {
    const limits = { max_upload_bytes: 100, allowed_extensions: ["mp3", "mp4"] };
    expect(uploadProblem({ name: "a.MP3", size: 100 }, limits)).toBeNull();
    expect(uploadProblem({ name: "a.flac", size: 1 }, limits)).toContain("Unsupported");
    expect(uploadProblem({ name: "mp3", size: 1 }, limits)).toContain("Unsupported");
    expect(uploadProblem({ name: "a.mp4", size: 0 }, limits)).toContain("empty");
    expect(uploadProblem({ name: "a.mp4", size: 101 }, limits)).toContain("limit");
  });
});
