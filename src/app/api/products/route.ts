import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireRole, isAuthorizationError, denyProductData } from "@/lib/auth/requireRole";
import { stripFudoManaged } from "@/lib/fudo/catalog-lock";
import { actorFromSession, dataFor, demoOrD1 } from "@/lib/data";
import { type Outcome, isSuccess, respond, serverError } from "@/lib/catalog/outcome";
import { publishAfterCatalogSync, publishProductChange } from "@/lib/gambeta/publish-server";
import { bulkPatch, bulkVisibilitySchema } from "@/lib/catalog/bulk-visibility";

// Imagen: vacía, cualquier URL https o data URL de imagen (modo demo, sin R2).
const MAX_DATA_URL_LENGTH = 7_000_000;
const imageSchema = z
  .string()
  .max(MAX_DATA_URL_LENGTH)
  .refine((v) => v === "" || v.startsWith("https://") || v.startsWith("data:image/"), {
    message: "Imagen inválida",
  });

const categoryIdSchema = z
  .union([z.string().uuid(), z.literal(""), z.null()])
  .transform((v) => (v === "" ? null : v));

const productFields = {
  name: z.string().trim().min(1, "El nombre es requerido").max(120),
  description: z.string().trim().max(500),
  price: z.number().finite().nonnegative().max(10_000_000),
  image_url: imageSchema,
  category_id: categoryIdSchema,
  is_active: z.boolean(),
  /** Interruptor del admin "Visible en el portal". No lo maneja Fudo: se puede cambiar en productos de Fudo. */
  show_in_portal: z.boolean(),
  /** Interruptor «Mostrar en el sitio web». Tampoco lo maneja Fudo; el sitio publica activo Y esto prendido. */
  show_in_site: z.boolean(),
  /** Apto celíacos. Tampoco lo maneja Fudo: se puede marcar en productos de Fudo. */
  sin_tacc: z.boolean(),
  /** Solo para retirar en los pedidos por WhatsApp. Tampoco lo maneja Fudo. */
  solo_retiro: z.boolean(),
  points_per_100: z.number().finite().min(0).max(1000).nullable(),
};

/** El modo demo no tiene la columna show_in_portal: no se le manda. */
function withoutPortalFlag<T extends { show_in_portal?: boolean; show_in_site?: boolean; sin_tacc?: boolean; solo_retiro?: boolean }>(row: T): Omit<T, "show_in_portal" | "show_in_site" | "sin_tacc" | "solo_retiro"> {
  const { show_in_portal: _omit, show_in_site: _omitSite, sin_tacc: _omitTacc, solo_retiro: _omitRetiro, ...rest } = row;
  void _omit;
  void _omitSite;
  void _omitTacc;
  void _omitRetiro;
  return rest;
}

const productSchema = z.object({
  ...productFields,
  description: productFields.description.default(""),
  image_url: productFields.image_url.default(""),
  category_id: productFields.category_id.default(null),
  is_active: productFields.is_active.default(true),
  show_in_portal: productFields.show_in_portal.default(true),
  show_in_site: productFields.show_in_site.default(true),
  sin_tacc: productFields.sin_tacc.default(false),
  solo_retiro: productFields.solo_retiro.default(false),
  points_per_100: productFields.points_per_100.default(null),
});

// Sin `.default()`: un PATCH parcial (por ejemplo solo `is_active`) no debe pisar foto ni descripción.
// Zod aplica los defaults aunque el campo sea opcional, por eso no se usa `productSchema.partial()`.
const updateSchema = z.object(productFields).partial().extend({ id: z.string().uuid() });

const FUDO_LOCKED_MSG = (ignored: string[]) =>
  `Este producto se administra desde Fudo (${ignored.join(", ")}). Cambialo allá y se actualiza solo.`;
const FUDO_DELETE_MSG = "Este producto viene de Fudo y volvería en la próxima sincronización. Desactivalo o borralo en Fudo.";

function limited(req: NextRequest, max: number) {
  return rateLimit(getClientIp(req), max, 60_000);
}

function fail(error: z.ZodError) {
  return NextResponse.json({ error: error.issues.map((i) => i.message).join("; ") }, { status: 400 });
}

/**
 * Catálogo completo (incluye inactivos) para el panel admin.
 */
export async function GET(req: NextRequest) {
  if (!(await limited(req, 120))) return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;
  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });

  try {
    const [products, categories] = await Promise.all([
      demoOrD1(
        async () => {
          const { data, error } = await createAdminClient().from("products").select("*").order("created_at", { ascending: false });
          if (error) throw new Error(error.message);
          return data ?? [];
        },
        async () => (await dataFor(actor)).catalogAdmin.products()
      ),
      demoOrD1(
        async () => {
          const { data, error } = await createAdminClient().from("categories").select("*").order("created_at", { ascending: true });
          if (error) throw new Error(error.message);
          return data ?? [];
        },
        async () => (await dataFor(actor)).catalogAdmin.categories()
      ),
    ]);
    return NextResponse.json({ products, categories });
  } catch (err) {
    return serverError("products.list", err);
  }
}

export async function POST(req: NextRequest) {
  if (!(await limited(req, 30))) return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;
  const denied = denyProductData(auth.user);
  if (denied) return denied;
  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });

  const parsed = productSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error);

  const id = crypto.randomUUID();
  try {
    const outcome = await demoOrD1<Outcome, Outcome>(
      async () => {
        const { data, error } = await createAdminClient().from("products").insert({ id, ...withoutPortalFlag(parsed.data) }).select().single();
        if (error) throw new Error(error.message);
        return { status: 201, body: data };
      },
      async () => ({ status: 201, body: await (await dataFor(actor)).catalogAdmin.createProduct(id, parsed.data) }),
    );
    return respond(outcome);
  } catch (err) {
    return serverError("products.create", err);
  }
}

export async function PATCH(req: NextRequest) {
  if (!(await limited(req, 60))) return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;
  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });

  const raw: unknown = await req.json().catch(() => null);
  if (raw && typeof raw === "object" && "ids" in raw) return patchMany(raw, actor);
  const denied = denyProductData(auth.user);
  if (denied) return denied;

  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) return fail(parsed.error);
  const { id, ...requested } = parsed.data;

  try {
    const outcome = await demoOrD1<Outcome, Outcome>(
      async () => {
        const db = createAdminClient();
        const current = await db.from("products").select("fudo_id").eq("id", id).maybeSingle();
        if (current.error) throw new Error(current.error.message);
        if (!current.data) return { status: 404, body: { error: "Producto no encontrado." } };
        // Nombre, precio, disponibilidad y categoría los manda Fudo: editarlos acá sería pisado en la próxima sincronización.
        const { patch, ignored } = stripFudoManaged(withoutPortalFlag(requested), (current.data as { fudo_id: number | null }).fudo_id ?? null);
        if (Object.keys(patch).length === 0) return { status: 409, body: { error: FUDO_LOCKED_MSG(ignored) } };
        const { data, error } = await db.from("products").update(patch).eq("id", id).select().single();
        if (error) throw new Error(error.message);
        return { status: 200, body: { ...data, ignored_fudo_fields: ignored } };
      },
      async () => {
        const r = await (await dataFor(actor)).catalogAdmin.updateProduct(id, requested);
        if (r.status === "not_found") return { status: 404, body: { error: "Producto no encontrado." } };
        if (r.status === "fudo_locked") return { status: 409, body: { error: FUDO_LOCKED_MSG(r.ignored) } };
        return { status: 200, body: { ...r.row, ignored_fudo_fields: r.ignored } };
      },
    );
    // Si el producto está vinculado con el sitio web, el cambio se publica en segundo plano (no demora la respuesta).
    if (outcome && isSuccess(outcome)) publishProductChange(id);
    return respond(outcome);
  } catch (err) {
    return serverError("products.update", err);
  }
}

/**
 * Cambio masivo de «Mostrar en el portal» / «Mostrar en el sitio web» (combos, promos). Solo esos dos campos. Si cambia
 * el del sitio, se publica UNA corrida completa en segundo plano (no una por producto).
 */
async function patchMany(raw: object, actor: ReturnType<typeof actorFromSession>) {
  const parsed = bulkVisibilitySchema.safeParse(raw);
  if (!parsed.success) return fail(parsed.error);
  const patch = bulkPatch(parsed.data);
  const ids = [...new Set(parsed.data.ids)];
  try {
    const results = await demoOrD1(
      async () => null,
      async () => {
        const catalog = (await dataFor(actor)).catalogAdmin;
        return Promise.all(ids.map((id) => catalog.updateProduct(id, patch)));
      },
    );
    if (!results) return NextResponse.json({ error: "El cambio masivo no está disponible en el modo demo." }, { status: 400 });
    const updated = results.flatMap((r) => (r.status === "ok" ? [r.row] : []));
    if (updated.length > 0 && patch.show_in_site !== undefined) publishAfterCatalogSync();
    return NextResponse.json({ success: true, updated: updated.length, missing: results.length - updated.length, products: updated });
  } catch (err) {
    return serverError("products.bulk", err);
  }
}

export async function DELETE(req: NextRequest) {
  if (!(await limited(req, 30))) return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;
  const denied = denyProductData(auth.user);
  if (denied) return denied;
  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });

  const id = z.string().uuid().safeParse(req.nextUrl.searchParams.get("id"));
  if (!id.success) return NextResponse.json({ error: "id inválido." }, { status: 400 });

  try {
    const outcome = await demoOrD1<Outcome, Outcome>(
      async () => {
        const db = createAdminClient();
        const current = await db.from("products").select("fudo_id").eq("id", id.data).maybeSingle();
        if (current.error) throw new Error(current.error.message);
        if ((current.data as { fudo_id: number | null } | null)?.fudo_id != null) {
          return { status: 409, body: { error: FUDO_DELETE_MSG } };
        }
        const { error } = await db.from("products").delete().eq("id", id.data);
        if (error) throw new Error(error.message);
        return { status: 200, body: { ok: true } };
      },
      async () => {
        const r = await (await dataFor(actor)).catalogAdmin.deleteProduct(id.data);
        if (r === "fudo_locked") return { status: 409, body: { error: FUDO_DELETE_MSG } };
        // Borrar algo que no existe es idempotente, igual que en Supabase.
        return { status: 200, body: { ok: true } };
      },
    );
    return respond(outcome);
  } catch (err) {
    return serverError("products.delete", err);
  }
}
