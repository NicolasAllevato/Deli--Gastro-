"use client";

import { compressImage } from "@/lib/gambeta/imagen-comprimir";
import { MAX_FOTO_BYTES, MAX_LADO_PX, type TipoFoto } from "./limits";
import type { SugerenciaFoto } from "./parse";
import type { FotoPedido } from "./review";

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Achica la foto a 512 px como máximo y la deja en menos de 300 KB (la mira un modelo; no hace falta más). */
export async function prepararFoto(id: string, file: File, carpeta: string): Promise<FotoPedido> {
  let small = await compressImage(file, { maxSide: MAX_LADO_PX, quality: 0.7, maxBytes: MAX_FOTO_BYTES });
  if (small.size > MAX_FOTO_BYTES) small = await compressImage(file, { maxSide: MAX_LADO_PX, quality: 0.45, maxBytes: MAX_FOTO_BYTES });
  return { id, nombre: file.name, carpeta, tipo: small.type as TipoFoto, datos: toBase64(await small.arrayBuffer()) };
}

export async function pedirSugerencias(fotos: FotoPedido[], signal: AbortSignal): Promise<SugerenciaFoto[]> {
  const res = await fetch("/api/admin/carta/fotos/sugerir", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fotos }),
    signal,
  });
  const json = (await res.json().catch(() => null)) as { sugerencias?: SugerenciaFoto[]; error?: string } | null;
  if (!res.ok || !json?.sugerencias) throw new Error(json?.error ?? "No se pudo consultar al agente de fotos. Seguí asignando los platos a mano.");
  return json.sugerencias;
}
