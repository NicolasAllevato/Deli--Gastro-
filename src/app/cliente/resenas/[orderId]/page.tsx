import { requireClientPage } from "@/lib/auth/clientPage";
import { readReviewLink } from "@/lib/google-reviews/server";
import ResenaForm from "./ResenaForm";

export const dynamic = "force-dynamic";

export default async function ResenaPage({ params }: { params: Promise<{ orderId: string }> }) {
  await requireClientPage();
  const { orderId } = await params;
  const mapsUrl = await readReviewLink();
  return <ResenaForm orderId={orderId} mapsUrl={mapsUrl} />;
}
