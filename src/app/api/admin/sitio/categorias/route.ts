import { NextRequest, NextResponse } from "next/server";
import { siteCategoriesApp } from "@/lib/data";
import { importCategoriesFromSite, previewCategories } from "@/lib/gambeta/categories";
import { saveCategoriesSchema } from "@/lib/gambeta/categories-input";
import { GambetaError } from "@/lib/gambeta/client";
import { categoriesSource, publishCategoriesChange } from "@/lib/gambeta/publish-server";
import { gambetaClient, gambetaMessage, guard, serverError } from "@/lib/gambeta/server";

/** Lo que la app tiene de categorías y orden, y qué se publicaría ahora (si el sitio responde). */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 20);
  if (denied || !actor) return denied;
  try {
    const store = await siteCategoriesApp.store(actor);
    const state = await store.read();
    const client = gambetaClient();
    const body = { ...state, empty: state.categories.length === 0, hasKey: client.hasKey };
    if (!client.hasKey || body.empty) return NextResponse.json({ ...body, pending: [] });
    try {
      const preview = await previewCategories(client, await categoriesSource(actor));
      return NextResponse.json({ ...body, pending: preview.fields });
    } catch (err) {
      return NextResponse.json({ ...body, pending: [], siteError: gambetaMessage(err) });
    }
  } catch (err) {
    return serverError("leer categorías y orden", err);
  }
}

/** «Traer del sitio»: agrega las categorías y el orden de productos que la app no tiene; no toca lo existente. */
export async function POST(req: NextRequest) {
  const { denied, actor } = await guard(req, 5);
  if (denied || !actor) return denied;
  const client = gambetaClient();
  if (!client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
  try {
    const store = await siteCategoriesApp.store(actor);
    const result = await importCategoriesFromSite(client, store);
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof GambetaError) return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
    return serverError("traer categorías y orden", err);
  }
}

/** «Guardar y publicar»: guarda en la app y publica al sitio en segundo plano. */
export async function PUT(req: NextRequest) {
  const { denied, actor } = await guard(req, 10);
  if (denied || !actor) return denied;
  const raw: unknown = await req.json().catch(() => null);
  const parsed = saveCategoriesSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos." }, { status: 400 });
  }
  try {
    const store = await siteCategoriesApp.store(actor);
    try {
      await store.save(parsed.data);
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "No se pudo guardar." }, { status: 400 });
    }
    publishCategoriesChange();
    return NextResponse.json({ success: true });
  } catch (err) {
    return serverError("guardar categorías y orden", err);
  }
}
