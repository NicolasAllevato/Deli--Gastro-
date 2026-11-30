import { Star } from "lucide-react";
import type { GoogleReviewsData } from "@/lib/google-reviews/types";

const stars = (n: number) => Array.from({ length: 5 }, (_, i) => i < Math.round(n));

function Stars({ value }: { value: number }) {
  return (
    <span className="inline-flex gap-0.5" role="img" aria-label={`${value} de 5 estrellas`}>
      {stars(value).map((on, i) => (
        <Star key={i} size={14} aria-hidden className={on ? "text-brand-orange fill-brand-orange" : "text-gray-300"} />
      ))}
    </span>
  );
}

/**
 * Reseñas de Google con la atribución que exigen los términos: autor con foto y link a su perfil,
 * fecha relativa y «Reseñas de Google» enlazado al lugar. Presentacional: sirve en servidor y en cliente.
 */
export function GoogleReviewsView({ data }: { data: GoogleReviewsData }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-headline font-black text-3xl text-gray-800">{data.rating?.toFixed(1) ?? "—"}</span>
        {data.rating !== null && <Stars value={data.rating} />}
        <span className="text-xs text-gray-500 font-medium">{data.totalCount} reseñas en Google</span>
      </div>

      {data.reviews.length > 0 && (
        <p className="text-xs text-gray-500">
          Últimas {data.reviews.length} que informa Google: promedio {data.recentAverage?.toFixed(1)}
        </p>
      )}

      <ul className="space-y-3">
        {data.reviews.map((r, i) => (
          <li key={`${r.authorName}-${i}`} className="neumorphic-inset rounded-2xl p-3 space-y-1.5">
            <div className="flex items-center gap-2.5">
              {r.authorPhotoUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- foto de Google (atribución): no pasa por el optimizador.
                <img src={r.authorPhotoUrl} alt="" width={32} height={32} referrerPolicy="no-referrer" className="w-8 h-8 rounded-full" />
              )}
              <div className="min-w-0 mr-auto">
                {r.authorUrl ? (
                  <a href={r.authorUrl} target="_blank" rel="noopener noreferrer" className="text-sm font-bold text-gray-800 hover:underline truncate block">
                    {r.authorName}
                  </a>
                ) : (
                  <span className="text-sm font-bold text-gray-800 truncate block">{r.authorName}</span>
                )}
                {r.relativeTime && <span className="text-[11px] text-gray-500">{r.relativeTime}</span>}
              </div>
              <Stars value={r.rating} />
            </div>
            {r.text && <p className="text-sm text-gray-600 leading-snug">{r.text}</p>}
          </li>
        ))}
      </ul>

      <p className="text-[11px] text-gray-500">
        {data.mapsUrl ? (
          <a href={data.mapsUrl} target="_blank" rel="noopener noreferrer" className="font-bold hover:underline">
            Reseñas de Google
          </a>
        ) : (
          <span className="font-bold">Reseñas de Google</span>
        )}
      </p>
    </div>
  );
}
