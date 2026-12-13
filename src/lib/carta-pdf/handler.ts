import { NextRequest, NextResponse } from "next/server";
import { formatDateAR } from "@/lib/time-ar";
import { getClientIp, rateLimit } from "@/utils/rate-limit";
import { leerAjustesTraducciones } from "@/lib/carta/ajustes-server";
import { crearTraductor, esIdioma } from "@/lib/carta/traducciones";
import { renderCartaPdf } from "./render";
import { cargarSeccionesCarta } from "./secciones";
import { entradaPdf, nombreArchivoPdf } from "./traducir";

/**
 * Carta pública en PDF con el diseño de la carta impresa. Con carta estructurada (/admin/carta) usa sus secciones
 * y líneas; sin ella, los productos del portal por categoría. Precios siempre vivos desde los productos.
 * `?lang=en|pt` lo traduce con los ajustes del local; sin `lang` (o español) sale igual que siempre.
 * Caché corta con stale-while-revalidate: un cambio de precio llega en minutos (la URL con su query es la clave). La comparten
 * /api/public/carta.pdf (la manda el bot) y /carta.pdf?descargar=1 (la descarga desde la carta web).
 */
export async function cartaPdfResponse(req: NextRequest): Promise<NextResponse> {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  try {
    const pedido = req.nextUrl.searchParams.get("lang");
    const idioma = esIdioma(pedido) ? pedido : "es";
    const [secciones, ajustes] = await Promise.all([cargarSeccionesCarta(), idioma === "es" ? undefined : leerAjustesTraducciones()]);
    const pdf = renderCartaPdf(entradaPdf(secciones, crearTraductor(ajustes), idioma, formatDateAR(new Date())));
    const download = req.nextUrl.searchParams.get("descargar") === "1";
    return new NextResponse(pdf as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${nombreArchivoPdf(idioma)}"`,
        "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (error: unknown) {
    console.error("[carta.pdf] no se pudo generar", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "No se pudo generar la carta." }, { status: 500 });
  }
}
