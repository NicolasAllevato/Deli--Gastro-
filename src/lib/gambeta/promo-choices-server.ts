/** Lectura de las elecciones de cada promo vinculada, con los mismos grupos y ids que usan el bot y el portal al cotizar. Un error de lectura se propaga. */
import { loadModifierCatalog } from "../order-options-server.ts";
import { choicesFromCatalog, type SiteChoice } from "./promo-choices.ts";

export async function promoChoicesSource(
  store: { listLinks(): Promise<{ appProductId: string; kind: string }[]> },
  db?: Awaited<ReturnType<typeof defaultDb>>,
): Promise<ReadonlyMap<string, SiteChoice[] | null>> {
  const ids = (await store.listLinks()).filter((l) => l.kind === "promotion").map((l) => l.appProductId);
  if (ids.length === 0) return new Map();
  const database = db ?? (await defaultDb());
  const { data: products, error: productsError } = await database.from("products").select("id, fudo_id").in("id", ids);
  if (productsError) throw new Error(productsError.message);
  const fudoIds = (products ?? []).flatMap((p) => (p.fudo_id === null ? [] : [Number(p.fudo_id)]));
  // Estricto: tomar una falla de lectura por «sin modificadores» publicaría `choices: null`.
  const catalog = await loadModifierCatalog(database, fudoIds, { strict: true });
  return new Map((products ?? []).map((p) => [p.id, p.fudo_id === null ? null : choicesFromCatalog(catalog, Number(p.fudo_id))] as const));
}


async function defaultDb() {
  return (await import("../../utils/db/admin.ts")).createAdminClient();
}
