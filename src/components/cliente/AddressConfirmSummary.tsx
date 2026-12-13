import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { readableMapLabel } from "@/lib/address-confidence";
import { formatAddressText, isAddressSearchable, normalizeAddressForm, type AddressForm } from "@/lib/client-address";
import type { Place } from "./AddressSearchForm";

export const UNEXACT_NOTICE = "El mapa no encontró tu dirección exacta: fijate que este sea el lugar correcto.";

interface Props {
  form: AddressForm;
  place: Place;
  /** Nombre (alias) de la dirección guardada; en el carrito no hay. */
  name?: string;
  /** Si llegamos a esa zona. */
  coverage: ReactNode;
}

/**
 * Resumen para confirmar un domicilio antes de guardarlo o pedir: los datos que escribió el cliente, el lugar que encontró el mapa
 * y si llegamos. Los textos del cliente y del mapa se muestran como texto plano y acotados.
 */
export function AddressConfirmSummary({ form, place, name, coverage }: Props) {
  const f = normalizeAddressForm(form);
  const mapPlace = readableMapLabel(place.label);
  const rows: Array<[string, string]> = [
    ...(name !== undefined ? ([["Nombre", name]] as Array<[string, string]>) : []),
    ["Dirección", isAddressSearchable(f) ? formatAddressText(f) : place.label],
    ...(f.between ? ([["Entre calles", f.between]] as Array<[string, string]>) : []),
    ...(f.notes ? ([["Referencias", f.notes]] as Array<[string, string]>) : []),
    ["Lugar en el mapa", mapPlace || "Sin nombre en el mapa"],
  ];

  return (
    <div className="space-y-3">
      <dl className="neumorphic-inset rounded-xl p-3 space-y-2 text-sm">
        {rows.map(([term, value]) => (
          <div key={term}>
            <dt className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">{term}</dt>
            <dd className="font-bold text-gray-700 break-words">{value}</dd>
          </div>
        ))}
        <div>
          <dt className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">Zona de entrega</dt>
          <dd>{coverage}</dd>
        </div>
      </dl>
      {place.verified !== true && (
        <p role="note" className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-yellow-50 border border-yellow-200 text-yellow-800 text-xs font-bold">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" aria-hidden />
          {UNEXACT_NOTICE}
        </p>
      )}
    </div>
  );
}
