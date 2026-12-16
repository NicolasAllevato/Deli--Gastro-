import { z } from "zod";
import { CUSTOMER_INFO_TEXT_MAX } from "./customer-info-keys.ts";

export { CUSTOMER_INFO_KEYS, CUSTOMER_INFO_LABELS, CUSTOMER_INFO_TEXT_KEYS, CUSTOMER_INFO_TEXT_MAX, PEAK_DELAY_KEY, type CustomerInfoKey } from "./customer-info-keys.ts";

const optionalText = z.string().trim().max(CUSTOMER_INFO_TEXT_MAX).optional();

/** Campos que acepta PATCH /api/config: textos vacíos borran el dato; la demora es un entero >= 0. */
export const customerInfoFields = {
  info_facturacion: optionalText,
  info_propina: optionalText,
  demora_pico_min: z.number().int().min(0).max(1440).optional(),
  info_devoluciones: optionalText,
  info_compensacion_reclamos: optionalText,
  info_puntos: optionalText,
  info_eventos: optionalText,
  info_alergenos: optionalText,
};
