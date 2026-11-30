import { z } from "zod";
import { LOCAL_TEXT_MAX } from "./fulfillment.ts";

export const LOCAL_WHATSAPP_MENSAJE_MAX = 200;
export const LOCAL_INSTAGRAM_MAX = 100;
export const LOCAL_CONDICIONES_MAX = 200;

/** Días de apertura (0 = domingo … 6 = sábado): enteros únicos, al menos uno. */
export const openDaysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1, "Elegí al menos un día de apertura")
  .refine((days) => new Set(days).size === days.length, "Días repetidos");

/** Claves de «Datos del local» en `global_config` que acepta PATCH /api/config. */
export const localConfigFields = {
  // La dirección no puede quedar vacía; el teléfono para el sitio sí (vacío = sin dato).
  local_direccion: z.string().trim().min(1).max(LOCAL_TEXT_MAX).optional(),
  local_telefono: z.string().trim().max(LOCAL_TEXT_MAX).optional(),
  // Extras que se publican al sitio; vacío = no tocar lo que ya tiene el sitio.
  local_whatsapp_mensaje: z.string().trim().max(LOCAL_WHATSAPP_MENSAJE_MAX).optional(),
  local_instagram: z.string().trim().max(LOCAL_INSTAGRAM_MAX).optional(),
  local_condiciones_delivery: z.string().trim().max(LOCAL_CONDICIONES_MAX).optional(),
};
