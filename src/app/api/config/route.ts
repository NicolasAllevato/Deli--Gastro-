import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireRole, isAuthorizationError, denyConfigKeys } from "@/lib/auth/requireRole";
import type { Json } from "@/types/database";
import { omitHiddenConfigRows } from "@/lib/auth/staff-guard";
import { actorFromSession, dataFor, demoOrD1 } from "@/lib/data";
import { promoListSchema } from "@/lib/promos";
import { PORTAL_DESTACADOS_KEY, portalDestacadosSchema } from "@/lib/portal-destacados";
import { PORTAL_ORDEN_MENU_KEY, portalOrdenMenuSchema } from "@/lib/portal-orden-menu";
import { PROMO_SCHEDULE_KEY, PROMO_SLOTS_KEY, promoScheduleSchema, promoSlotsSchema } from "@/lib/promos-schedule";
import { COURIER_ASSIGN_MODES, COURIER_ASSIGN_MODE_KEY } from "@/lib/courier-assign";
import { DAILY_SUMMARY_KEY, dailySummarySettingsSchema } from "@/lib/daily-summary/settings";
import { isAllowedAppPhotoUrl } from "@/lib/gambeta/photos";
import { LOGO_URL_MAX, SITE_BRAND_KEYS, SITE_LOGO_KEY, SITE_TEXTS_KEY, siteTextsSchema } from "@/lib/gambeta/texts";
import { publishBusinessChange, publishPromoScheduleChange, publishTextsChange } from "@/lib/gambeta/publish-server";
import { OPEN_DAYS_KEY } from "@/lib/agent/hours";
import { SITE_BUSINESS_KEYS } from "@/lib/gambeta/business";
import { localConfigFields, openDaysSchema } from "@/lib/local-config";
import { customerInfoFields } from "@/lib/customer-info-config";
import { botConfigFields } from "@/lib/agent/bot-config";
import { isOpenWAConfigured } from "@/lib/whatsapp/openwa";
import { OPENWA_NOT_CONFIGURED } from "@/lib/whatsapp/manual-sender";
import { WHATSAPP_PROVIDERS, WHATSAPP_PROVIDER_KEY } from "@/lib/whatsapp/provider";
import { FOTOS_ACTIVO_KEY, FOTOS_MODELO_KEY, FOTOS_MODELO_PATRON, FOTOS_TOPE_KEY, FOTOS_TOPE_MAX, FOTOS_TOPE_MIN } from "@/lib/agente-fotos/settings";
import { PLACE_ID_KEY } from "@/lib/google-reviews/types";

// Sólo estas keys pueden escribirse — evita que un PATCH inyecte filas
// arbitrarias en `global_config`.
const nivelSchema = z.object({
  nombre: z.string().trim().min(1).max(60),
  desde: z.number().finite().nonnegative(),
}).catchall(z.unknown());

const configPatchSchema = z.object({
  cancelacion_min: z.number().finite().nonnegative().optional(),
  google_maps_url: z.url().optional(),
  [PLACE_ID_KEY]: z.union([z.string().trim().regex(/^[A-Za-z0-9_-]{10,200}$/, "Place ID inválido"), z.literal("")]).optional(),
  costo_por_km: z.number().finite().nonnegative().optional(),
  tiempo_entrega_min: z.number().finite().nonnegative().optional(),
  radio_delivery_km: z.number().finite().positive().max(100).optional(),
  local_lat: z.number().min(-90).max(90).optional(),
  local_lng: z.number().min(-180).max(180).optional(),
  modo_pausa: z.boolean().optional(),
  horario_apertura: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horario inválido (HH:MM)").optional(),
  [OPEN_DAYS_KEY]: openDaysSchema.optional(),
  horario_cierre: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horario inválido (HH:MM)").optional(),
  negocio_nombre: z.string().trim().min(1).max(80).optional(),
  agente_activo: z.boolean().optional(),
  agente_audios: z.boolean().optional(),
  agente_nombre: z.string().trim().min(1).max(40).optional(),
  agente_tono: z.string().trim().min(1).max(200).optional(),
  agente_instrucciones: z.string().trim().max(1000).optional(),
  [FOTOS_ACTIVO_KEY]: z.boolean().optional(),
  [FOTOS_TOPE_KEY]: z.number().finite().min(FOTOS_TOPE_MIN).max(FOTOS_TOPE_MAX).optional(),
  [FOTOS_MODELO_KEY]: z.string().trim().regex(FOTOS_MODELO_PATRON, "Modelo inválido").optional(),
  puntos_por_100: z.number().finite().nonnegative().optional(),
  puntos_minimos: z.number().finite().nonnegative().optional(),
  puntos_vencimiento_dias: z.number().finite().nonnegative().optional(),
  puntos_bienvenida: z.number().finite().nonnegative().optional(),
  notif_webhook: z.union([z.url(), z.literal("")]).optional(),
  notif_email_from: z.union([z.email(), z.literal("")]).optional(),
  notif_template: z.string().max(4000).optional(),
  niveles_lealtad: z.array(nivelSchema).max(20).optional(),
  promos_del_dia: promoListSchema.optional(),
  [PROMO_SCHEDULE_KEY]: promoScheduleSchema.optional(),
  [PROMO_SLOTS_KEY]: promoSlotsSchema.optional(),
  [PORTAL_DESTACADOS_KEY]: portalDestacadosSchema.optional(),
  [PORTAL_ORDEN_MENU_KEY]: portalOrdenMenuSchema.optional(),
  [DAILY_SUMMARY_KEY]: dailySummarySettingsSchema.optional(),
  [COURIER_ASSIGN_MODE_KEY]: z.enum(COURIER_ASSIGN_MODES).optional(),
  [SITE_TEXTS_KEY]: siteTextsSchema.optional(),
  [SITE_LOGO_KEY]: z.union([z.url().max(LOGO_URL_MAX), z.literal("")]).optional(),
  [WHATSAPP_PROVIDER_KEY]: z.enum(WHATSAPP_PROVIDERS).optional(),
  ...localConfigFields,
  ...customerInfoFields,
  ...botConfigFields,
}).strict();

function zodErrorMessage(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join("; ");
}

export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 60, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }

  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;

  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });
  try {
    const rows = await demoOrD1(
      async () => {
        const { data, error } = await createAdminClient().from("global_config").select("key, value");
        if (error) throw new Error(error.message);
        return data ?? [];
      },
      async () => (await dataFor(actor)).catalog.listConfig()
    );
    return NextResponse.json(Object.fromEntries(omitHiddenConfigRows(rows, auth.user.app_metadata).map((r) => [r.key, r.value])));
  } catch (err) {
    console.error("[config] lectura", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 60, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }

  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Body inválido." }, { status: 400 });
  }

  const parsed = configPatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: zodErrorMessage(parsed.error) }, { status: 400 });
  }

  if (parsed.data[WHATSAPP_PROVIDER_KEY] === "openwa" && !isOpenWAConfigured()) {
    return NextResponse.json({ error: OPENWA_NOT_CONFIGURED }, { status: 400 });
  }

  const logo = parsed.data[SITE_LOGO_KEY];
  if (logo && !isAllowedAppPhotoUrl(logo, process.env.R2_PUBLIC_BASE_URL)) {
    return NextResponse.json({ error: "El logo tiene que estar subido en el almacenamiento de la app." }, { status: 400 });
  }

  const rows: Array<{ key: string; value: Json }> = Object.entries(parsed.data).map(
    ([key, value]) => ({ key, value: value as Json }),
  );
  if (rows.length === 0) return NextResponse.json({ ok: true });

  // Permisos por sección: Zonas guarda el radio y el local, el Agente IA sus ajustes, el resto es de Configuración.
  const forbidden = denyConfigKeys(auth.user, rows.map((r) => r.key));
  if (forbidden) return forbidden;

  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });
  try {
    await demoOrD1(
      async () => {
        const { error } = await createAdminClient().from("global_config").upsert(rows, { onConflict: "key" });
        if (error) throw new Error(error.message);
      },
      async () => (await dataFor(actor)).catalog.setConfigMany(rows),
    );
  } catch (err) {
    console.error("[config] escritura", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  }
  if (rows.some((r) => SITE_BUSINESS_KEYS.has(r.key))) publishBusinessChange();
  if (rows.some((r) => SITE_BRAND_KEYS.has(r.key))) publishTextsChange();
  if (rows.some((r) => r.key === PROMO_SCHEDULE_KEY || r.key === PROMO_SLOTS_KEY)) publishPromoScheduleChange();
  return NextResponse.json({ ok: true });
}
