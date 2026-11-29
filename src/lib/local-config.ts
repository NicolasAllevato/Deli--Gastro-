import { z } from "zod";
import { LOCAL_TEXT_MAX } from "./fulfillment.ts";

/** Claves de «Datos del local» en `global_config` que acepta PATCH /api/config. */
export const localConfigFields = {
  // La dirección no puede quedar vacía; teléfono y horarios para el sitio sí (vacío = sin dato).
  local_direccion: z.string().trim().min(1).max(LOCAL_TEXT_MAX).optional(),
  local_telefono: z.string().trim().max(LOCAL_TEXT_MAX).optional(),
  local_horarios_texto: z.string().trim().max(LOCAL_TEXT_MAX).optional(),
};
