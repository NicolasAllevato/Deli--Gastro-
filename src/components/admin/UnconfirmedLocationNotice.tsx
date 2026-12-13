import { AlertTriangle, ExternalLink } from "lucide-react";
import { cn } from "@/lib/cn";
import { mapPointUrl, readableMapLabel, unconfirmedDetail } from "@/lib/address-confidence";

interface Props {
  /** Lugar que encontró el mapa (texto plano). */
  mapLabel: string | null;
  /** `compact`: etiqueta del tablero, con el detalle en el tooltip y para lectores de pantalla. `full`: aviso con el lugar a la vista. */
  variant?: "compact" | "full";
  /** Con el punto del pedido, el aviso completo ofrece verlo en Google Maps. */
  point?: { lat: number; lng: number } | null;
  className?: string;
}

/**
 * Aviso interno «Ubicación sin confirmar»: el cliente eligió su dirección entre candidatos del mapa y no hubo una coincidencia
 * única. Es informativo: no bloquea aceptar ni despachar el pedido. Los textos salen como texto plano.
 */
export function UnconfirmedLocationNotice({ mapLabel, variant = "full", point, className }: Props) {
  const place = readableMapLabel(mapLabel);

  if (variant === "compact") {
    return (
      <span title={unconfirmedDetail(mapLabel)} className={cn("badge-yellow self-start inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold", className)}>
        <AlertTriangle size={11} aria-hidden />
        Ubicación sin confirmar
        {place && <span className="sr-only">. En el mapa: {place}</span>}
      </span>
    );
  }

  return (
    <div role="note" className={cn("flex items-start gap-2 px-3 py-2.5 rounded-xl bg-yellow-50 border border-yellow-200 text-yellow-800 text-xs", className)}>
      <AlertTriangle size={16} className="shrink-0 mt-0.5" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        <p className="font-black">Ubicación sin confirmar</p>
        {place && <p className="font-bold break-words">En el mapa: {place}</p>}
        {point && (
          <a
            href={mapPointUrl(point.lat, point.lng)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 min-h-11 sm:min-h-0 font-bold underline"
          >
            <ExternalLink size={12} aria-hidden /> Ver el punto en Google Maps
          </a>
        )}
      </div>
    </div>
  );
}
