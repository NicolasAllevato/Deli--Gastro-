import type { CartaPdfItem } from "./render.ts";

/** Estilo «gustos» (empanadas): el único precio de la sección, el del primer ítem que tenga uno. */
export function precioUnicoGustos(items: readonly CartaPdfItem[]): number | undefined {
  return items.flatMap((i) => i.precios).find((p): p is number => typeof p === "number");
}
