import { LyricsScreen } from "@/components/lyrics/LyricsScreen";

export default async function LyricsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  const { tab } = await searchParams;
  return <LyricsScreen key={id} projectId={id} initialTab={tab === "timing" ? "timing" : "text"} />;
}
