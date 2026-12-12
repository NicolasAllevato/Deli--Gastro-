import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { cartaApp, dataFor, demoOrD1, usesD1, type Actor } from "@/lib/data";
import { cargarSeccionesCarta } from "@/lib/carta-pdf/secciones";
import { createAdminClient } from "@/utils/db/admin";
import { leerAjustesTraduccionesEstricto } from "@/lib/carta/ajustes-server";
import { guardCarta } from "@/lib/carta/route-guard";
import { vistaTraducciones } from "@/lib/carta/vista-admin";
import { ajustesSchema, CARTA_TRADUCCIONES_KEY } from "@/lib/carta/traducciones";

const bodySchema = z.object({ traducciones: ajustesSchema }).strict();

/** La carta guardada (con inactivos). El modo demo no tiene la tabla de la carta: usa lo mismo que muestra la web. */
async function seccionesGuardadas(actor: Actor) {
  return usesD1() ? (await cartaApp.admin(actor)).secciones : cargarSeccionesCarta();
}

/** Idiomas de la carta: los textos de la carta guardada con su traducción efectiva (ajuste o base). Solo admin. */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guardCarta(req, 60);
  if (denied) return denied;
  try {
    const [secciones, ajustes] = await Promise.all([seccionesGuardadas(actor), leerAjustesTraduccionesEstricto()]);
    return NextResponse.json(vistaTraducciones(secciones, ajustes));
  } catch (err) {
    console.error("[admin/carta/traducciones] leer", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "No se pudieron leer las traducciones." }, { status: 500 });
  }
}

/** Reemplaza todos los ajustes del local (lo que no está acá vuelve a la base en código). */
export async function PUT(req: NextRequest) {
  const { denied, actor, user } = await guardCarta(req, 20);
  if (denied) return denied;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos." }, { status: 400 });
  }
  const mapa = parsed.data.traducciones;
  try {
    await demoOrD1(
      async () => {
        const { error } = await createAdminClient().from("global_config").upsert([{ key: CARTA_TRADUCCIONES_KEY, value: mapa }], { onConflict: "key" });
        if (error) throw new Error(error.message);
      },
      async () => (await dataFor(actor)).catalog.setConfig(CARTA_TRADUCCIONES_KEY, mapa),
    );
  } catch (err) {
    console.error("[admin/carta/traducciones] guardar", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "No se pudo guardar." }, { status: 500 });
  }
  if (usesD1()) {
    try {
      await (await dataFor(actor)).audit.record({
        actorId: user.id,
        actorEmail: user.email,
        action: "carta_traducciones.update",
        detail: { entradas: Object.keys(mapa).length },
      });
    } catch (err) {
      console.error("[admin/carta/traducciones] auditoría", err instanceof Error ? err.message : String(err));
    }
  }
  return NextResponse.json({ ok: true, entradas: Object.keys(mapa).length });
}
