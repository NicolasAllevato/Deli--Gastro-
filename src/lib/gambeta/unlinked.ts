/** Lo marcado «Mostrar en el sitio web» que no está en el sitio porque no tiene vínculo. Módulo puro. */
import type { PublishAppProduct, PublishLink } from "../data/site-publish.ts";
import { isComboProduct } from "../promo-names.ts";

export interface UnlinkedItem {
  appProductId: string;
  name: string;
  /** Pesos. */
  price: number;
}

export interface Unlinked {
  promos: UnlinkedItem[];
  products: UnlinkedItem[];
}

export function unlinkedVisible(
  candidates: ReadonlyArray<PublishAppProduct & { categoryName: string | null }>,
  links: ReadonlyArray<Pick<PublishLink, "appProductId">>,
): Unlinked {
  const linked = new Set(links.map((l) => l.appProductId));
  const pending = candidates
    .filter((c) => c.isActive && c.showInSite && c.priceCents > 0 && !linked.has(c.id))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
  const item = (c: (typeof pending)[number]): UnlinkedItem => ({ appProductId: c.id, name: c.name, price: c.priceCents / 100 });
  const isPromo = (c: (typeof pending)[number]) => isComboProduct(c.name, c.categoryName, c.priceCents);
  return { promos: pending.filter(isPromo).map(item), products: pending.filter((c) => !isPromo(c)).map(item) };
}
