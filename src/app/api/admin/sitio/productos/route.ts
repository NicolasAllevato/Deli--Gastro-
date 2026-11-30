import { NextRequest, NextResponse } from "next/server";
import { siteCategoriesApp, siteProductsApp, sitePublishApp, type Actor } from "@/lib/data";
import { GambetaError } from "@/lib/gambeta/client";
import { importProductsFromSite } from "@/lib/gambeta/products";
import { importProductsSchema, saveProductSchema } from "@/lib/gambeta/products-input";
import { isNewId } from "@/lib/gambeta/products-model";
import { previewProducts } from "@/lib/gambeta/publish";
import { publishDeps, publishSiteProductChange } from "@/lib/gambeta/publish-server";
import { gambetaClient, gambetaMessage, guard, serverError } from "@/lib/gambeta/server";

/**
 * Productos del sitio editables desde la app: nombre, descripción y variantes. Los PRECIOS y el estado activo salen de Fudo
 * (vínculos): acá solo se muestran, con la variante vinculada a qué producto de Fudo. Mismo guard que el resto de
 * /api/admin/sitio (solo admin) y límite de pedidos.
 */

async function loadView(actor: Actor) {
  const repo = await siteProductsApp.repo(actor);
  const store = await sitePublishApp.store(actor);
  const [rows, links, cats] = await Promise.all([repo.list(), store.listLinks(), (await siteCategoriesApp.store(actor)).read()]);
  const productLinks = links.filter((l) => l.kind === "product");
  const apps = new Map((await store.listAppProducts(productLinks.map((l) => l.appProductId))).map((p) => [p.id, p]));
  const products = rows.map((row) => ({
    ...row,
    /** Variantes (null = el producto sin variante) cuyo precio y estado vienen de un producto de Fudo. */
    linked: productLinks
      .filter((l) => l.siteId === row.siteId)
      .map((l) => ({ variantId: l.siteVariantId, appName: apps.get(l.appProductId)?.name ?? null, price: apps.has(l.appProductId) ? Math.round((apps.get(l.appProductId)?.priceCents ?? 0) / 100) : null })),
  }));
  return { products, categories: cats.categories.map((c) => ({ siteId: c.siteId, name: c.name, sortOrder: c.sortOrder })) };
}

/** Productos de la app (copia local) y qué se publicaría ahora, con las bajas que esperan confirmación. */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 30);
  if (denied || !actor) return denied;
  try {
    const { products, categories } = await loadView(actor);
    const client = gambetaClient();
    const base = { products, categories, empty: products.length === 0, hasKey: client.hasKey, pending: [] as unknown[] };
    if (!client.hasKey || base.empty) return NextResponse.json(base);
    try {
      return NextResponse.json({ ...base, pending: await previewProducts(await publishDeps(actor)) });
    } catch (err) {
      return NextResponse.json({ ...base, siteError: gambetaMessage(err) });
    }
  } catch (err) {
    return serverError("leer productos", err);
  }
}

/** «Traer del sitio»: copia nombre, descripción, variantes y precios; las filas con cambios sin publicar se conservan salvo `force`. */
export async function POST(req: NextRequest) {
  const { denied, actor } = await guard(req, 5);
  if (denied || !actor) return denied;
  const parsed = importProductsSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
  try {
    const result = await importProductsFromSite(client, await siteProductsApp.repo(actor), parsed.data.force);
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("traer productos", err);
  }
}

/** «Guardar y publicar» un producto. Las bajas solo se aplican con `confirmDeletes` (diálogo de la pantalla). */
export async function PUT(req: NextRequest) {
  const { denied, actor } = await guard(req, 20);
  if (denied || !actor) return denied;
  const parsed = saveProductSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos." }, { status: 400 });
  const { confirmDeletes, ...edit } = parsed.data;
  try {
    const repo = await siteProductsApp.repo(actor);
    const stored = (await repo.list()).find((p) => p.siteId === edit.siteId);
    if (!stored) return NextResponse.json({ error: "El producto no está registrado: usá «Traer del sitio»." }, { status: 404 });
    const known = new Set(stored.variants.map((v) => v.id));
    if (edit.variants.some((v) => !isNewId(v.id) && !known.has(v.id))) {
      return NextResponse.json({ error: "La carta cambió: recargá la pantalla antes de guardar." }, { status: 409 });
    }
    await repo.save(edit);
    publishSiteProductChange(edit.siteId, confirmDeletes);
    return NextResponse.json({ success: true });
  } catch (err) {
    return serverError("guardar producto", err);
  }
}
