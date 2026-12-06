import { NextRequest, NextResponse } from "next/server";
import { sitePromosApp, sitePublishApp, type Actor } from "@/lib/data";
import { GambetaError } from "@/lib/gambeta/client";
import { isAllowedAppPhotoUrl } from "@/lib/gambeta/photos";
import { importPromosFromSite, parsePromoEdit, previewPromos, promoStatus } from "@/lib/gambeta/promos";
import { linkedPromoIds, publishPromosChange } from "@/lib/gambeta/promos-server";
import { gambetaClient, gambetaMessage, guard, serverError } from "@/lib/gambeta/server";
import { resolveUploadsWorkerConfig, uploadViaWorker } from "@/lib/storage/uploads-worker";

/**
 * Promos del sitio editables desde la app. Mismo guard que el resto de /api/admin/sitio (solo admin = sección
 * «configuración» del panel) y límite de pedidos.
 */

async function loadView(actor: Actor) {
  const repo = await sitePromosApp.repo(actor);
  const store = await sitePublishApp.store(actor);
  const [rows, links] = await Promise.all([repo.source.list(), store.listLinks()]);
  const promoLinks = links.filter((l) => l.kind === "promotion");
  const apps = new Map((await store.listAppProducts(promoLinks.map((l) => l.appProductId))).map((p) => [p.id, p]));
  const now = new Date();
  const promos = rows.map((row) => {
    const mine = promoLinks.filter((l) => l.siteId === row.siteId);
    const app = apps.get(mine[0]?.appProductId ?? "");
    return {
      ...row,
      status: promoStatus(row, now),
      /** Si está vinculada, precio y estado vienen del producto de la app (solo lectura en el editor). */
      linked: mine.length > 0 ? { appName: app?.name ?? null, price: app ? Math.round(app.priceCents / 100) : null, active: app?.isActive ?? null } : null,
    };
  });
  return { promos, linkedIds: linkedPromoIds(links), source: repo.source };
}

/** Promos de la app, qué se publicaría ahora y los productos del sitio para armar los ítems. */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 30);
  if (denied || !actor) return denied;
  try {
    const { promos, linkedIds, source } = await loadView(actor);
    const client = gambetaClient();
    const base = { promos, empty: promos.length === 0, hasKey: client.hasKey, products: [] as unknown[], pending: [] as string[] };
    if (!client.hasKey) return NextResponse.json(base);
    try {
      const catalog = await client.getCatalog();
      const products = catalog.flatMap((c) =>
        c.products.map((p) => ({ id: p.id, name: p.name, category: c.name, variants: p.variants.map((v) => ({ id: v.id, label: v.label })) })),
      );
      const preview = await previewPromos(client, source, { publicBaseUrl: process.env.R2_PUBLIC_BASE_URL }, linkedIds);
      return NextResponse.json({ ...base, products, pending: preview.fields, warnings: preview.warnings ?? [] });
    } catch (err) {
      return NextResponse.json({ ...base, siteError: gambetaMessage(err) });
    }
  } catch (err) {
    return serverError("leer promos", err);
  }
}

/** «Traer del sitio»: copia las promos del sitio que la app todavía no tiene. */
export async function POST(req: NextRequest) {
  const { denied, actor } = await guard(req, 5);
  if (denied || !actor) return denied;
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
  try {
    const workerConfig = await resolveUploadsWorkerConfig();
    const result = await importPromosFromSite(client, (await sitePromosApp.repo(actor)).source, {
      storeImage: workerConfig ? (bytes, contentType) => uploadViaWorker(workerConfig, bytes, contentType) : null,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("traer promos", err);
  }
}

/** «Guardar y publicar»: alta (sin `id`) o edición. Se publica en segundo plano. */
export async function PUT(req: NextRequest) {
  const { denied, actor } = await guard(req, 20);
  if (denied || !actor) return denied;
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  const { id, ...fields } = body as Record<string, unknown>;
  if (id !== undefined && id !== null && (typeof id !== "string" || id.length === 0 || id.length > 64)) {
    return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });
  }
  const parsed = parsePromoEdit(fields);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  if (parsed.value.imageUrl && !isAllowedAppPhotoUrl(parsed.value.imageUrl, process.env.R2_PUBLIC_BASE_URL)) {
    return NextResponse.json({ error: "La foto tiene que estar subida a la app." }, { status: 400 });
  }
  try {
    const saved = await (await sitePromosApp.repo(actor)).save(typeof id === "string" ? id : null, parsed.value);
    if (!saved) return NextResponse.json({ error: "No se encontró la promo." }, { status: 404 });
    publishPromosChange();
    return NextResponse.json({ success: true, promo: saved });
  } catch (err) {
    return serverError("guardar promo", err);
  }
}

/** Solo se borran las promos que nunca llegaron al sitio; las demás se desactivan desde el editor. */
export async function DELETE(req: NextRequest) {
  const { denied, actor } = await guard(req, 20);
  if (denied || !actor) return denied;
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!id || id.length > 64) return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });
  try {
    const removed = await (await sitePromosApp.repo(actor)).removeUnpublished(id);
    if (!removed) return NextResponse.json({ error: "Solo se pueden borrar promos que todavía no están en el sitio. Desactivala." }, { status: 409 });
    return NextResponse.json({ success: true });
  } catch (err) {
    return serverError("borrar promo", err);
  }
}
