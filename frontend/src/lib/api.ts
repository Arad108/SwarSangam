import { createApiClient } from "@swarsangam/shared";

export const api = createApiClient(
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000",
);

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}
