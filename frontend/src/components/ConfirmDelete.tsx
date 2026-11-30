"use client";

import { useEffect, useRef, useState } from "react";

import { messageOf } from "@/lib/api";

interface Props {
  projectName: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmDelete({ projectName, onConfirm, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="border-line bg-surface text-cream m-auto w-[min(28rem,90vw)] rounded-[1.25rem] border p-6 backdrop:bg-black/70"
    >
      <h2 className="font-display text-2xl">Delete this project?</h2>
      <p className="text-muted mt-3 text-sm">
        <span className="text-cream">{projectName}</span>, its uploaded media and everything created
        from it will be permanently removed from this computer.
      </p>
      {error && (
        <p role="alert" className="text-danger mt-3 text-sm">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn bg-danger text-ink" onClick={confirm} disabled={busy}>
          {busy ? "Deleting…" : "Delete project"}
        </button>
      </div>
    </dialog>
  );
}
