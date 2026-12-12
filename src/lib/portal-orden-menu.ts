import { z } from "zod";

/** Orden que el local elige para los grupos del menú del portal (claves de ProductGroup). */
export const PORTAL_ORDEN_MENU_KEY = "portal_orden_menu";
export const MAX_ORDEN_MENU = 40;
const MAX_KEY_LENGTH = 80;

export const portalOrdenMenuSchema = z.array(z.string().trim().min(1).max(MAX_KEY_LENGTH)).max(MAX_ORDEN_MENU);

/** Lee lo guardado (array o string JSON); descarta lo que no sea texto, los repetidos y lo que pase los topes. */
export function parsePortalOrdenMenu(raw: unknown): string[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const key = item.trim();
    if (key === "" || key.length > MAX_KEY_LENGTH) continue;
    seen.add(key);
    if (seen.size >= MAX_ORDEN_MENU) break;
  }
  return [...seen];
}

/**
 * Aplica el orden guardado a los grupos, que llegan en su orden natural. Los guardados van en ese orden; cada grupo
 * nuevo (no guardado) se inserta justo después de su vecino natural anterior ya ubicado, o al principio si no tiene.
 */
export function applyGroupOrder<G extends { key: string }>(natural: readonly G[], order: readonly string[]): G[] {
  if (order.length === 0) return [...natural];
  const naturalIndex = new Map(natural.map((g, i) => [g.key, i]));
  const rank = new Map(order.map((k, i) => [k, i]));
  const result = natural
    .filter((g) => rank.has(g.key))
    .sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
  natural.forEach((group, i) => {
    if (rank.has(group.key)) return;
    let at = 0;
    result.forEach((placed, pos) => {
      if (naturalIndex.get(placed.key)! < i) at = Math.max(at, pos + 1);
    });
    result.splice(at, 0, group);
  });
  return result;
}
