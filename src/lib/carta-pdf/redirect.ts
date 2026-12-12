/**
 * Destino de /carta.pdf: la carta web, salvo con `?descargar=1` (descarga del PDF). Devuelve null si hay que servir el PDF.
 * El destino es relativo al host pedido: con una URL absoluta se filtraría el host interno de OpenNext.
 */
export function redirigirCartaPdf(params: URLSearchParams): Response | null {
  if (params.get("descargar") === "1") return null;
  return new Response(null, { status: 307, headers: { Location: "/carta", "Cache-Control": "no-store" } });
}
