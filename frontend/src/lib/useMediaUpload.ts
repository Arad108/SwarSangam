"use client";

import { uploadProblem, type Project } from "@swarsangam/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api";

export function useMediaUpload() {
  const [progress, setProgress] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);

  // Leaving the page cancels the upload instead of leaving it running unseen.
  useEffect(() => () => controller.current?.abort(), []);

  const check = useCallback(async (file: File) => {
    const problem = uploadProblem(file, await api.health());
    if (problem) throw new Error(problem);
  }, []);

  const upload = useCallback(async (projectId: string, file: File): Promise<Project> => {
    const active = new AbortController();
    controller.current = active;
    setProgress(0);
    try {
      return await api.uploadMedia(projectId, file, file.name, {
        signal: active.signal,
        onProgress: setProgress,
      });
    } finally {
      controller.current = null;
      setProgress(null);
    }
  }, []);

  const cancel = useCallback(() => controller.current?.abort(), []);

  return { progress, check, upload, cancel };
}
