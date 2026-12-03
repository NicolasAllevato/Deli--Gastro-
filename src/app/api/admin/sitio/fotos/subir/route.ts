import { NextRequest, NextResponse } from "next/server";
import { GambetaError } from "@/lib/gambeta/client";
import { MAX_PHOTO_BYTES } from "@/lib/gambeta/photos";
import { gambetaClient, gambetaMessage, guard, serverError } from "@/lib/gambeta/server";

const ALLOWED_TYPES: Readonly<Record<string, string>> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Sube una foto a la galería del sitio (`POST /media`, carpeta gallery) y devuelve su URL; no la agrega a ninguna lista. */
export async function POST(req: NextRequest) {
  const { denied, actor } = await guard(req, 30);
  if (denied || !actor) return denied;
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });

  let file: FormDataEntryValue | null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    return NextResponse.json({ error: "No se pudo leer la foto." }, { status: 400 });
  }
  if (!(file instanceof File)) return NextResponse.json({ error: "Falta la foto." }, { status: 400 });
  const ext = ALLOWED_TYPES[file.type];
  if (!ext) return NextResponse.json({ error: "La foto debe ser JPG, PNG o WEBP." }, { status: 400 });
  if (file.size === 0) return NextResponse.json({ error: "La foto está vacía." }, { status: 400 });
  if (file.size > MAX_PHOTO_BYTES) return NextResponse.json({ error: "La foto supera los 5 MB." }, { status: 400 });

  try {
    const uploaded = await client.uploadMedia({ bytes: await file.arrayBuffer(), contentType: file.type, filename: `foto.${ext}` }, "gallery");
    return NextResponse.json({ success: true, url: uploaded.url });
  } catch (err) {
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("subir foto del sitio", err);
  }
}
