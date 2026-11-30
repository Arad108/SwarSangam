"use client";

import { formatBytes } from "@swarsangam/shared";
import { useState, type DragEvent } from "react";

interface Props {
  file: File | null;
  onSelect: (file: File | null) => void;
  disabled?: boolean;
}

export function FilePicker({ file, onSelect, disabled = false }: Props) {
  const [dragging, setDragging] = useState(false);

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files[0];
    if (dropped && !disabled) onSelect(dropped);
  }

  return (
    <label
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={drop}
      className={`flex min-h-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border border-dashed p-5 text-center transition-colors focus-within:outline-2 focus-within:outline-saffron ${
        dragging ? "border-saffron bg-saffron/10" : "border-line hover:border-muted"
      }`}
    >
      <input
        type="file"
        accept=".mp4,.mov,.mp3,.wav"
        className="sr-only"
        disabled={disabled}
        onChange={(event) => {
          onSelect(event.target.files?.[0] ?? null);
          // Allows choosing the same file again after an error.
          event.target.value = "";
        }}
      />
      {file ? (
        <>
          <span className="max-w-full break-all font-medium">{file.name}</span>
          <span className="text-muted text-xs">{formatBytes(file.size)} · click to change</span>
        </>
      ) : (
        <>
          <span className="font-medium">Drop a song here, or click to choose</span>
          <span className="text-muted text-xs">MP4, MOV, MP3 or WAV</span>
        </>
      )}
    </label>
  );
}
