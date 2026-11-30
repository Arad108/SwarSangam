import { PlayerScreen } from "@/components/player/PlayerScreen";

export default async function PlayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PlayerScreen key={id} projectId={id} />;
}
