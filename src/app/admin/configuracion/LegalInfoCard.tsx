"use client";

import { Field } from "@/components/ui/Field";
import {
  LEGAL_INFO_KEYS,
  LOCAL_DOMICILIO_LEGAL_MAX,
  LOCAL_EMAIL_DATOS_MAX,
  LOCAL_RAZON_SOCIAL_MAX,
  legalInfoErrors,
  type LegalInfoKey,
} from "@/lib/local-config";

export type LegalInfoValues = Record<LegalInfoKey, string>;

export const EMPTY_LEGAL_INFO: LegalInfoValues = {
  local_razon_social: "",
  local_cuit: "",
  local_domicilio_legal: "",
  local_email_datos: "",
};

export function legalInfoFromConfig(data: Record<string, unknown>): LegalInfoValues {
  const out = { ...EMPTY_LEGAL_INFO };
  for (const key of LEGAL_INFO_KEYS) out[key] = typeof data[key] === "string" ? (data[key] as string) : "";
  return out;
}

export function LegalInfoCard({ values, onChange }: { values: LegalInfoValues; onChange: (key: LegalInfoKey, value: string) => void }) {
  const errors = legalInfoErrors(values);
  return (
    <div className="pt-2 border-t border-gray-200/60 space-y-4">
      <div>
        <p className="text-xs font-bold text-gray-500 uppercase tracking-widest">Datos legales del local</p>
        <p className="text-2xs text-gray-500 mt-0.5">
          Se muestran en la página de privacidad del sitio. El mail es público: usá uno del local. Vacío = no se muestra.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field
          label="Razón social"
          name="local_razon_social"
          maxLength={LOCAL_RAZON_SOCIAL_MAX}
          value={values.local_razon_social}
          onChange={(e) => onChange("local_razon_social", e.target.value)}
        />
        <Field
          label="CUIT"
          name="local_cuit"
          inputMode="numeric"
          maxLength={13}
          value={values.local_cuit}
          error={errors.local_cuit}
          onChange={(e) => onChange("local_cuit", e.target.value)}
        />
        <Field
          label="Domicilio legal"
          name="local_domicilio_legal"
          maxLength={LOCAL_DOMICILIO_LEGAL_MAX}
          value={values.local_domicilio_legal}
          onChange={(e) => onChange("local_domicilio_legal", e.target.value)}
        />
        <Field
          label="Mail para consultas de datos personales"
          name="local_email_datos"
          type="email"
          maxLength={LOCAL_EMAIL_DATOS_MAX}
          value={values.local_email_datos}
          error={errors.local_email_datos}
          onChange={(e) => onChange("local_email_datos", e.target.value)}
        />
      </div>
    </div>
  );
}
