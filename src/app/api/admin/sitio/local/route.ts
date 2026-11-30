import { NextRequest, NextResponse } from "next/server";
import { importBusinessFromSite } from "@/lib/gambeta/business";
import { textsSource } from "@/lib/gambeta/publish-server";
import { gambetaClient, gambetaMessage, guard, serverError } from "@/lib/gambeta/server";
import { GambetaError } from "@/lib/gambeta/client";

/** «Traer del sitio» para los datos del local: mensaje de WhatsApp, Instagram y condiciones de delivery (solo lo que la app tiene vacío). */
export async function POST(req: NextRequest) {
  const { denied, actor } = await guard(req, 5);
  if (denied || !actor) return denied;
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
  try {
    const result = await importBusinessFromSite(client, textsSource(actor));
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("traer datos del local", err);
  }
}
