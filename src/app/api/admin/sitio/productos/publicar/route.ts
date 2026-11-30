import { NextRequest, NextResponse } from "next/server";
import { publishProductsSchema } from "@/lib/gambeta/products-input";
import { runPublishAs } from "@/lib/gambeta/publish-server";
import { guard, serverError } from "@/lib/gambeta/server";

/** «Confirmar y publicar»: aplica, para esos productos, las bajas de variantes/precios que el usuario revisó en el diálogo. */
export async function POST(req: NextRequest) {
  const { denied, actor } = await guard(req, 5);
  if (denied || !actor) return denied;
  const parsed = publishProductsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  try {
    const outcome = await runPublishAs(actor, { trigger: "manual", onlySiteIds: parsed.data.siteIds, confirmDeletes: parsed.data.siteIds });
    if (outcome.status === "sin_clave") return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
    if (outcome.status === "ocupado") return NextResponse.json({ error: "Ya hay una publicación en curso. Probá en unos minutos." }, { status: 409 });
    if (outcome.status === "sin_vinculos") return NextResponse.json({ error: "Nada para publicar." }, { status: 400 });
    return NextResponse.json({ success: true, ...outcome });
  } catch (err) {
    return serverError("confirmar y publicar productos", err);
  }
}
