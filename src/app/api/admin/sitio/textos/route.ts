import { NextRequest, NextResponse } from "next/server";
import { GambetaError } from "@/lib/gambeta/client";
import { publishDeps, textsSource } from "@/lib/gambeta/publish-server";
import { gambetaClient, gambetaMessage, guard, serverError } from "@/lib/gambeta/server";
import { SITE_LOGO_KEY, importFromSite, previewTexts, textsPatchFrom } from "@/lib/gambeta/texts";
import { resolveUploadsWorkerConfig, uploadViaWorker } from "@/lib/storage/uploads-worker";

/** Lo que la app tiene cargado de textos y logo, y qué se publicaría ahora (si el sitio responde). */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 20);
  if (denied || !actor) return denied;
  try {
    const source = textsSource(actor);
    const config = await source.readConfig();
    const texts = textsPatchFrom(config);
    const raw = config[SITE_LOGO_KEY];
    const logoUrl = typeof raw === "string" ? raw : "";
    const body = { texts, logoUrl, empty: Object.keys(texts).length === 0 && !logoUrl, hasKey: gambetaClient().hasKey };
    if (!body.hasKey) return NextResponse.json({ ...body, pending: [] });
    try {
      const deps = await publishDeps(actor);
      const preview = await previewTexts(deps.client, source, { publicBaseUrl: deps.publicBaseUrl });
      return NextResponse.json({ ...body, pending: preview.fields });
    } catch (err) {
      return NextResponse.json({ ...body, pending: [], siteError: gambetaMessage(err) });
    }
  } catch (err) {
    return serverError("leer textos y logo", err);
  }
}

/** «Traer del sitio»: copia a la app los textos y el logo del sitio que la app todavía no tiene cargados. */
export async function POST(req: NextRequest) {
  const { denied, actor } = await guard(req, 5);
  if (denied || !actor) return denied;
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
  try {
    const workerConfig = await resolveUploadsWorkerConfig();
    const result = await importFromSite(client, textsSource(actor), {
      publicBaseUrl: process.env.R2_PUBLIC_BASE_URL,
      storeLogo: workerConfig ? (bytes, contentType) => uploadViaWorker(workerConfig, bytes, contentType) : null,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("traer textos y logo", err);
  }
}
