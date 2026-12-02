import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { BrandMediaError, PHOTO_GROUPS, buildBrandPutBody, parseBrandPhotos } from "@/lib/gambeta/brand-media";
import { GambetaError } from "@/lib/gambeta/client";
import { gambetaClient, gambetaMessage, guard, serverError } from "@/lib/gambeta/server";

const NO_KEY = { error: "Falta cargar la clave de la API del sitio web." };

/** Fotos de la portada y del local tal como están hoy en el sitio (listas null = vacías). */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 30);
  if (denied || !actor) return denied;
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json({ hasKey: false, hero_images: [], local_images: [] });
  try {
    const photos = parseBrandPhotos(await client.getBrand());
    return NextResponse.json({ hasKey: true, ...photos });
  } catch (err) {
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("leer fotos del sitio", err);
  }
}

const putSchema = z.object({ grupo: z.enum(PHOTO_GROUPS), urls: z.array(z.string()).max(12) }).strict();

/** Publica la lista completa y ordenada de UN grupo (el otro no se toca). */
export async function PUT(req: NextRequest) {
  const { denied, actor } = await guard(req, 30);
  if (denied || !actor) return denied;
  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json(NO_KEY, { status: 400 });
  try {
    const body = buildBrandPutBody(parsed.data.grupo, parsed.data.urls);
    await client.putBrand(body);
    return NextResponse.json({ success: true, ...parseBrandPhotos(await client.getBrand()) });
  } catch (err) {
    if (err instanceof BrandMediaError) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("guardar fotos del sitio", err);
  }
}
