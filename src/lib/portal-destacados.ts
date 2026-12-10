import { z } from "zod";

/** Bloque superior del portal del cliente: lo que el admin destaca en Promos del día. */
export const PORTAL_DESTACADOS_KEY = "portal_destacados";
export const MAX_DESTACADOS = 6;
export const DEFAULT_DESTACADOS_LABEL = "Especial del chef";

export const portalDestacadosSchema = z.object({
  etiqueta: z.string().trim().min(1, "Poné una etiqueta").max(30, "La etiqueta admite hasta 30 caracteres"),
  productos: z.array(z.string().uuid()).max(MAX_DESTACADOS, `Hasta ${MAX_DESTACADOS} productos destacados`),
});

export type PortalDestacados = z.infer<typeof portalDestacadosSchema>;

/** Lee lo guardado; si es inválido o falta, devuelve los valores por defecto (sin productos). */
export function parsePortalDestacados(raw: unknown): PortalDestacados {
  const parsed = portalDestacadosSchema.safeParse(raw);
  return parsed.success ? parsed.data : { etiqueta: DEFAULT_DESTACADOS_LABEL, productos: [] };
}

/**
 * Productos a destacar, en el orden configurado. Descarta ids repetidos o que ya no estén entre los
 * disponibles (inactivos/ocultos); sin ninguno válido cae al más caro, como antes de que fuera editable.
 */
export function pickFeatured<T extends { id: string; price: number }>(ids: readonly string[], available: readonly T[]): T[] {
  const byId = new Map(available.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const chosen = ids.flatMap((id) => {
    const product = byId.get(id);
    if (!product || seen.has(id)) return [];
    seen.add(id);
    return [product];
  });
  if (chosen.length > 0) return chosen;
  const priciest = [...available].sort((a, b) => b.price - a.price)[0];
  return priciest ? [priciest] : [];
}
