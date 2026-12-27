import { NextRequest, NextResponse } from "next/server";
import { comboSelectionSchema, previewCombos, publishCombos } from "@/lib/gambeta/combos-publish";
import { publishDeps } from "@/lib/gambeta/publish-server";
import { gambetaMessage, guard, serverError } from "@/lib/gambeta/server";

/** Vista previa: combos de la app que se darían de alta en el sitio (no escribe nada). */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 20);
  if (denied || !actor) return denied;
  try {
    const deps = await publishDeps(actor);
    if (!deps.client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
    try {
      return NextResponse.json({ success: true, ...(await previewCombos(deps)) });
    } catch (err) {
      return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    }
  } catch (err) {
    return serverError("vista previa de combos", err);
  }
}

/** Da de alta la próxima tanda (o los `appProductIds` elegidos). Exige `confirm: true`: la UI muestra antes la vista previa. */
export async function POST(req: NextRequest) {
  const { denied, actor, userId } = await guard(req, 5);
  if (denied || !actor) return denied;
  const body = (await req.json().catch(() => null)) as { confirm?: unknown } | null;
  if (body?.confirm !== true) return NextResponse.json({ error: "Falta la confirmación." }, { status: 400 });
  const parsed = comboSelectionSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "La lista de combos elegidos no es válida." }, { status: 400 });
  try {
    const result = await publishCombos(await publishDeps(actor), userId, parsed.data.appProductIds);
    if (result.status === "sin_clave") return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
    if (result.status === "ocupado") return NextResponse.json({ error: "Ya hay una publicación en curso. Probá en unos minutos." }, { status: 409 });
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return serverError("alta de combos", err);
  }
}
