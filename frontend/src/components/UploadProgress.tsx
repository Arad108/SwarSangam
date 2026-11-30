interface Props {
  progress: number;
  onCancel: () => void;
}

export function UploadProgress({ progress, onCancel }: Props) {
  const percent = Math.round(progress * 100);
  const checking = percent >= 100;

  return (
    <div className="flex items-center gap-4">
      <div className="flex-1">
        <div className="mb-1 text-sm" aria-live="polite">
          {checking ? "Checking the file…" : `Uploading ${percent}%`}
        </div>
        <progress
          value={percent}
          max={100}
          className="[&::-webkit-progress-bar]:bg-raised [&::-webkit-progress-value]:bg-saffron h-2 w-full overflow-hidden rounded-full"
        />
      </div>
      <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={checking}>
        Cancel
      </button>
    </div>
  );
}
