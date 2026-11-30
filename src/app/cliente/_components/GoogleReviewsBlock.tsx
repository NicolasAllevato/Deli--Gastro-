import { GoogleReviewsView } from "@/components/google-reviews/GoogleReviewsView";
import { loadGoogleReviews } from "@/lib/google-reviews/server";

/** «Lo que dicen en Google» (portal). Sin conexión o con error no muestra nada. Server component: la clave nunca sale del servidor. */
export async function GoogleReviewsBlock() {
  const result = await loadGoogleReviews();
  if (result.status !== "ok" || result.data.totalCount === 0) return null;
  return (
    <div className="px-5 mb-8">
      <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Lo que dicen en Google</p>
      <div className="neumorphic rounded-3xl p-4">
        <GoogleReviewsView data={result.data} />
      </div>
    </div>
  );
}
