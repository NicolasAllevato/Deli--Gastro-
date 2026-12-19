import { z } from "zod";

export const MAX_FOTOS_PEDIDO = 5;
export const MAX_FOTO_BYTES = 300 * 1024;
export const MAX_LADO_PX = 512;
export const MAX_ALTERNATIVAS = 3;
export const MAX_PRODUCTOS_CATALOGO = 300;
export const TIPOS_FOTO = ["image/jpeg", "image/png", "image/webp"] as const;
export type TipoFoto = (typeof TIPOS_FOTO)[number];

/** Largo máximo del base64 de una foto de MAX_FOTO_BYTES. */
const MAX_BASE64 = Math.ceil(MAX_FOTO_BYTES / 3) * 4;
/** Tope del cuerpo entero del pedido (fotos en base64 + nombres), con holgura para el JSON. */
export const MAX_CUERPO_BYTES = MAX_FOTOS_PEDIDO * MAX_BASE64 + 16 * 1024;

const fotoSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    nombre: z.string().max(300),
    carpeta: z.string().max(300).optional(),
    tipo: z.enum(TIPOS_FOTO),
    datos: z.string().min(16).max(MAX_BASE64),
  })
  .strict();

export const pedidoSchema = z.object({ fotos: z.array(fotoSchema).min(1).max(MAX_FOTOS_PEDIDO) }).strict();

export interface FotoEntrada {
  id: string;
  nombre: string;
  carpeta: string;
  tipo: TipoFoto;
  datos: string;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Los primeros bytes de la imagen: no se confía en el tipo que declara el navegador. */
function firmaDe(base64: string): TipoFoto | null {
  let cabecera: string;
  try {
    cabecera = atob(base64.slice(0, 16));
  } catch {
    return null;
  }
  const bytes = Array.from(cabecera, (c) => c.charCodeAt(0));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.slice(0, 4).join() === "137,80,78,71") return "image/png";
  if (cabecera.slice(0, 4) === "RIFF" && cabecera.slice(8, 12) === "WEBP") return "image/webp";
  return null;
}

export const bytesDeBase64 = (base64: string): number => {
  const relleno = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - relleno;
};

/** Texto del navegador que va al prompt: sin saltos de línea ni caracteres de control, y corto. */
export function limpiarTexto(valor: string | undefined, max: number): string {
  return (valor ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export type ResultadoValidacion = { ok: true; fotos: FotoEntrada[] } | { ok: false; error: string };

/** Valida el cuerpo del pedido: cantidad, tipo declarado, firma real de la imagen y tamaño. */
export function validarPedido(cuerpo: unknown): ResultadoValidacion {
  const parsed = pedidoSchema.safeParse(cuerpo);
  if (!parsed.success) return { ok: false, error: `Mandá entre 1 y ${MAX_FOTOS_PEDIDO} fotos válidas.` };
  const ids = new Set<string>();
  const fotos: FotoEntrada[] = [];
  for (const f of parsed.data.fotos) {
    if (ids.has(f.id)) return { ok: false, error: "Hay fotos repetidas en el pedido." };
    ids.add(f.id);
    if (f.datos.length % 4 !== 0 || !BASE64.test(f.datos)) return { ok: false, error: "Una de las fotos no se pudo leer." };
    if (bytesDeBase64(f.datos) > MAX_FOTO_BYTES) {
      return { ok: false, error: `Cada foto pesa como máximo ${MAX_FOTO_BYTES / 1024} KB al mandarla al agente.` };
    }
    if (firmaDe(f.datos) !== f.tipo) return { ok: false, error: "Una de las fotos no es un JPG, PNG o WEBP válido." };
    fotos.push({ id: f.id, nombre: limpiarTexto(f.nombre, 80), carpeta: limpiarTexto(f.carpeta, 60), tipo: f.tipo, datos: f.datos });
  }
  return { ok: true, fotos };
}
