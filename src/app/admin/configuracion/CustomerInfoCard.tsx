"use client";

import { Field } from "@/components/ui/Field";
import {
  CUSTOMER_INFO_LABELS,
  CUSTOMER_INFO_TEXT_KEYS,
  CUSTOMER_INFO_TEXT_MAX,
  PEAK_DELAY_KEY,
  type CustomerInfoKey,
} from "@/lib/customer-info-keys";

export type CustomerInfoValues = Record<CustomerInfoKey, string>;

export const EMPTY_CUSTOMER_INFO: CustomerInfoValues = {
  info_facturacion: "",
  info_propina: "",
  demora_pico_min: "",
  info_devoluciones: "",
  info_compensacion_reclamos: "",
  info_puntos: "",
  info_eventos: "",
  info_alergenos: "",
};

/** Texto cargado → valor de pantalla (la demora llega como número; vacío si falta o es 0). */
export function customerInfoFromConfig(data: Record<string, unknown>): CustomerInfoValues {
  const out = { ...EMPTY_CUSTOMER_INFO };
  for (const key of CUSTOMER_INFO_TEXT_KEYS) out[key] = typeof data[key] === "string" ? (data[key] as string) : "";
  const peak = Number(data[PEAK_DELAY_KEY]);
  out[PEAK_DELAY_KEY] = Number.isFinite(peak) && peak > 0 ? String(Math.floor(peak)) : "";
  return out;
}

/** Valor de pantalla → lo que acepta PATCH /api/config (la demora vacía se guarda como 0 = sin dato). */
export function customerInfoPayloadValue(key: CustomerInfoKey, value: string): string | number {
  if (key !== PEAK_DELAY_KEY) return value;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function CustomerInfoCard({ values, onChange }: { values: CustomerInfoValues; onChange: (key: CustomerInfoKey, value: string) => void }) {
  return (
    <div className="pt-2 border-t border-gray-200/60 space-y-4">
      <div>
        <p className="text-xs font-bold text-gray-500 uppercase tracking-widest">Información para el cliente</p>
        <p className="text-[11px] text-gray-500 mt-0.5">
          Lo usa el bot de WhatsApp para responder. Si lo dejás vacío, el bot deriva al local.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {CUSTOMER_INFO_TEXT_KEYS.map((key) => (
          <Field
            key={key}
            as="textarea"
            rows={3}
            label={CUSTOMER_INFO_LABELS[key]}
            name={key}
            maxLength={CUSTOMER_INFO_TEXT_MAX}
            value={values[key]}
            onChange={(e) => onChange(key, e.target.value)}
          />
        ))}
        <Field
          label={CUSTOMER_INFO_LABELS[PEAK_DELAY_KEY]}
          name={PEAK_DELAY_KEY}
          type="number"
          min={0}
          step={1}
          value={values[PEAK_DELAY_KEY]}
          onChange={(e) => onChange(PEAK_DELAY_KEY, e.target.value)}
          hint="Minutos extra que tarda el pedido en horario pico. Vacío = sin dato."
        />
      </div>
    </div>
  );
}
