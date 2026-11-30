/** Presentation helpers with no platform dependencies. */

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}`
    : `${minutes}:${rest}`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** Returns a reason the file cannot be uploaded, or null when it looks acceptable. */
export function uploadProblem(
  file: { name: string; size: number },
  limits: { max_upload_bytes: number; allowed_extensions: string[] },
): string | null {
  const dot = file.name.lastIndexOf(".");
  const extension = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (!limits.allowed_extensions.includes(extension)) {
    const supported = limits.allowed_extensions.map((item) => item.toUpperCase()).join(", ");
    return `Unsupported file type. Supported formats: ${supported}.`;
  }
  if (file.size === 0) return "The file is empty.";
  if (file.size > limits.max_upload_bytes) {
    return `The file is larger than the ${formatBytes(limits.max_upload_bytes)} upload limit.`;
  }
  return null;
}
