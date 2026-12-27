import { z } from "zod";
import { normalizeCuit } from "./cuit.ts";
import { LOCAL_TEXT_MAX } from "./fulfillment.ts";

export const LOCAL_WHATSAPP_MENSAJE_MAX = 200;
export const LOCAL_INSTAGRAM_MAX = 100;
export const LOCAL_CONDICIONES_MAX = 200;
export const LOCAL_RAZON_SOCIAL_MAX = 120;
export const LOCAL_DOMICILIO_LEGAL_MAX = 160;
export const LOCAL_EMAIL_DATOS_MAX = 120;

/** Días de apertura (0 = domingo … 6 = sábado): enteros únicos, al menos uno. */
export const openDaysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1, "Elegí al menos un día de apertura")
  .refine((days) => new Set(days).size === days.length, "Días repetidos");

/** «Datos legales del local»: todos opcionales; vacío borra el dato publicado en el sitio. */
export const legalInfoFields = {
  local_razon_social: z.string().trim().max(LOCAL_RAZON_SOCIAL_MAX).optional(),
  local_cuit: z
    .string()
    .trim()
    .refine((v) => v === "" || normalizeCuit(v) !== null, "CUIT inválido: revisá los 11 números")
    .transform((v) => normalizeCuit(v) ?? "")
    .optional(),
  local_domicilio_legal: z.string().trim().max(LOCAL_DOMICILIO_LEGAL_MAX).optional(),
  local_email_datos: z
    .string()
    .trim()
    .max(LOCAL_EMAIL_DATOS_MAX)
    .refine((v) => v === "" || z.email().safeParse(v).success, "Mail inválido")
    .optional(),
};

export type LegalInfoKey = keyof typeof legalInfoFields;
export const LEGAL_INFO_KEYS = Object.keys(legalInfoFields) as LegalInfoKey[];

/** Mensaje de error por campo inválido; vacío si se puede guardar. */
export function legalInfoErrors(values: Record<LegalInfoKey, string>): Partial<Record<LegalInfoKey, string>> {
  const errors: Partial<Record<LegalInfoKey, string>> = {};
  for (const key of LEGAL_INFO_KEYS) {
    const parsed = legalInfoFields[key].safeParse(values[key]);
    if (!parsed.success) errors[key] = parsed.error.issues[0].message;
  }
  return errors;
}

/** Claves de «Datos del local» en `global_config` que acepta PATCH /api/config. */
export const localConfigFields = {
  // La dirección no puede quedar vacía; el teléfono para el sitio sí (vacío = sin dato).
  local_direccion: z.string().trim().min(1).max(LOCAL_TEXT_MAX).optional(),
  local_telefono: z.string().trim().max(LOCAL_TEXT_MAX).optional(),
  // Extras que se publican al sitio; vacío = no tocar lo que ya tiene el sitio.
  local_whatsapp_mensaje: z.string().trim().max(LOCAL_WHATSAPP_MENSAJE_MAX).optional(),
  local_instagram: z.string().trim().max(LOCAL_INSTAGRAM_MAX).optional(),
  local_condiciones_delivery: z.string().trim().max(LOCAL_CONDICIONES_MAX).optional(),
  ...legalInfoFields,
};
