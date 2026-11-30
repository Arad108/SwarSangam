"use client";

import { isAlignmentActive, type AlignmentStatus } from "@swarsangam/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, messageOf } from "@/lib/api";

const POLL_MS = 1000;

/**
 * Automatic timing for a project: start, follow and cancel it. Calls
 * `onSucceeded` once when a run this page watched finishes successfully.
 */
export function useAlignment(projectId: string, onSucceeded: (status: AlignmentStatus) => void) {
  const [status, setStatus] = useState<AlignmentStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const watching = useRef(false);
  const succeeded = useRef(onSucceeded);
  succeeded.current = onSucceeded;

  const accept = useCallback((next: AlignmentStatus) => {
    setStatus(next);
    if (isAlignmentActive(next)) watching.current = true;
    else if (watching.current) {
      watching.current = false;
      if (next.state === "succeeded") succeeded.current(next);
    }
  }, []);

  // Picks up a run started before this page opened.
  useEffect(() => {
    const controller = new AbortController();
    api.alignmentStatus(projectId, controller.signal).then(accept, () => undefined);
    return () => controller.abort();
  }, [projectId, accept]);

  const active = status !== null && isAlignmentActive(status);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      api.alignmentStatus(projectId).then(
        (next) => {
          setError(null);
          accept(next);
        },
        (caught: unknown) => {
          setError(messageOf(caught));
          setStatus((current) => (current ? { ...current } : current)); // poll again
        },
      );
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [active, status, projectId, accept]);

  const start = useCallback(async () => {
    setError(null);
    try {
      accept(await api.startAlignment(projectId));
    } catch (caught) {
      setError(messageOf(caught));
    }
  }, [projectId, accept]);

  const cancel = useCallback(async () => {
    try {
      accept(await api.cancelAlignment(projectId));
    } catch (caught) {
      setError(messageOf(caught));
    }
  }, [projectId, accept]);

  return { status, error, active, start, cancel };
}
