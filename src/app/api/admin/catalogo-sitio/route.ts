import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import { actorFromSession, catalogoSitioApp, siteLinksApp } from "@/lib/data";
import { buildCartas } from "@/lib/gambeta/cartas";
import { gambetaClient, gambetaMessage, loadSite } from "@/lib/gambeta/server";
import { createSiteCache } from "@/lib/gambeta/site-cache";

type Site = Awaited<ReturnType<typeof loadSite>>;

const SITE_TTL_MS = 60_000;
const siteCache = createSiteCache<Site>(SITE_TTL_MS);

/**
 * Cartas del sitio (Salón, Delivery, Promos) con su estado contra Fudo. SOLO LECTURA.
 * Permiso: sección «catalogo» (ver), resuelto por el mapa de rutas de permissions.ts dentro de requireRole.
 * Nunca devuelve la clave del sitio ni datos de clientes: solo nombres, variantes y precios de la carta.
 */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;
  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });
  try {
    const client = gambetaClient();
    if (!client.hasKey) {
      return NextResponse.json({ ok: false, error: "Falta cargar la clave de la API del sitio web.", cartas: null });
    }
    let site: Site;
    try {
      site = await siteCache.get(() => loadSite(client));
    } catch (err) {
      return NextResponse.json({ ok: false, error: gambetaMessage(err), cartas: null });
    }
    const [links, appProducts] = await Promise.all([siteLinksApp.list(actor), catalogoSitioApp.products(actor)]);
    const cartas = buildCartas({
      catalog: site.catalog,
      promotions: site.promotions,
      links: links.map((l) => ({ appProductId: l.appProductId, kind: l.kind, siteId: l.siteId, siteVariantId: l.siteVariantId })),
      appProducts,
    });
    return NextResponse.json({ ok: true, cartas });
  } catch (err) {
    console.error("[admin/catalogo-sitio] leer", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "No se pudo leer las cartas del sitio." }, { status: 500 });
  }
}
