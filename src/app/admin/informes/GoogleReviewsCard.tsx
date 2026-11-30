"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { GoogleReviewsView } from "@/components/google-reviews/GoogleReviewsView";
import type { GoogleReviewsResult } from "@/lib/google-reviews/types";

/** «Reseñas de Google» del panel: separado de las reseñas propias de la app (no se mezclan métricas). */
export function GoogleReviewsCard() {
  const [result, setResult] = useState<GoogleReviewsResult | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/admin/resenas-google", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<GoogleReviewsResult>) : Promise.reject(new Error(String(r.status)))))
      .then((json) => alive && setResult(json))
      .catch(() => alive && setResult({ status: "error", message: "No se pudieron leer las reseñas de Google." }));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section className="neumorphic rounded-3xl p-4 sm:p-5 space-y-3" aria-labelledby="google-reviews-title">
      <h2 id="google-reviews-title" className="font-headline font-bold text-sm text-gray-700">Reseñas de Google</h2>
      {!result && <p className="text-xs text-gray-500">Cargando…</p>}
      {result?.status === "ok" && <GoogleReviewsView data={result.data} />}
      {result?.status === "not_configured" && (
        <p className="text-xs text-gray-600">
          Conectá Google para ver acá las reseñas del local.{" "}
          {result.missing === "key"
            ? "Falta cargar el secreto GOOGLE_PLACES_API_KEY en el servidor."
            : <>Falta el Place ID: cargalo en <Link href="/admin/configuracion" className="font-bold text-brand-orange">Configuración → General</Link>.</>}
        </p>
      )}
      {result?.status === "error" && <p role="alert" className="text-xs font-bold text-red-600">{result.message}</p>}
    </section>
  );
}
