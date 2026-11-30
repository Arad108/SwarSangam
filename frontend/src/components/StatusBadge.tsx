import { isProcessingActive, type Project } from "@swarsangam/shared";

function describe(project: Project): { label: string; className: string } {
  const quiet = "border-line text-muted";
  const warm = "border-saffron/60 text-saffron";
  const bad = "border-danger/60 text-danger";
  if (project.status === "awaiting_media") return { label: "Needs media", className: quiet };
  if (project.status === "media_missing") return { label: "Media file missing", className: bad };
  if (isProcessingActive(project.processing)) return { label: "Processing…", className: warm };
  if (project.tracks.length > 0) {
    return { label: "Vocals separated", className: "border-emerald-400/60 text-emerald-300" };
  }
  if (project.processing.state === "failed") return { label: "Processing failed", className: bad };
  return { label: "Media imported", className: warm };
}

export function StatusBadge({ project }: { project: Project }) {
  const { label, className } = describe(project);
  return (
    <span className={`whitespace-nowrap rounded-full border px-3 py-0.5 text-xs ${className}`}>
      {label}
    </span>
  );
}
