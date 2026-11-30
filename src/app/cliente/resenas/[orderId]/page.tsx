import { requireClientPage } from "@/lib/auth/clientPage";
import { readReviewLink } from "@/lib/google-reviews/server";
import ResenaForm from "./ResenaForm";

export const dynamic = "force-dynamic";

/** Respaldo si el admin todavía no cargó el link de Google Maps. */
const FALLBACK_REVIEW_URL = "https://maps.google.com/?q=La+Gambeta+Pizzeria+Paraguay+4402+Palermo";

export default async function ResenaPage({ params }: { params: Promise<{ orderId: string }> }) {
  await requireClientPage();
  const { orderId } = await params;
  const mapsUrl = (await readReviewLink()) ?? FALLBACK_REVIEW_URL;
  return <ResenaForm orderId={orderId} mapsUrl={mapsUrl} />;
}
